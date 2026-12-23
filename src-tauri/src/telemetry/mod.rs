//! Content-free telemetry. Nothing leaves the device unless an official build carries a connection
//! string and the person, told what is sent, left it on ([`answer`]); a switch in Settings turns it
//! off again. What does leave carries no paths, file names, note titles, folder identifiers, search
//! queries, content or location:
//!
//! - **Failures** — a panic, a default folder that cannot be made — are `tauri-kit-diagnostics`
//!   reports: built from an allowlist only (the kind of failure, our own source frames, the details
//!   `registry.json` declares — an OS error number), appended to a file in the `reports` folder of
//!   the app's log folder — exactly what would be sent, readable by the person — and sent from there
//!   in the background. What could not go out yet stays for the next launch, so a panic is delivered
//!   even though the process it ended cannot send it. What was recorded before a build first
//!   sent anything, or while the person had it turned off, is never sent (`forgo_before_sending`).
//! - **`app.launch`** — one usage event per start, which is not a failure and so not a report.

pub mod answer;
pub mod envelope;
pub mod event;

use event::{EnvFacts, LaunchEvent};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{LazyLock, Mutex, OnceLock};
use tauri_kit_diagnostics::{
    adopt, mark_sent, segments, tidy, FrameRule, Layer, Registry, Report, Reporter, Segment, Sink,
    MAX_STREAM_BYTES,
};

/// Whether this build can send at all. Absent/blank ⇒ disabled (dev, test, forks, and
/// official builds whose CI has not injected the string yet).
pub const ENV_VAR: &str = "TEXTREE_TELEMETRY_CONNECTION";

const VERSION: &str = env!("CARGO_PKG_VERSION");

/// What a report may carry besides its kind and our own source frames — declared, compiled in.
static REGISTRY: LazyLock<Registry> = LazyLock::new(|| {
    Registry::from_json(include_str!("registry.json"))
        .expect("telemetry/registry.json is a registry")
});

/// This process, as reports name it — the role the AI helper's own telemetry sits beside.
static SHELL: LazyLock<Layer> =
    LazyLock::new(|| REGISTRY.layer("textree-desktop", FrameRule::rust_source()));

/// Set once the log folder is known (`start`); a failure before that is not recorded.
static REPORTER: OnceLock<Reporter> = OnceLock::new();

/// This process's file in the reports folder, held for as long as the process writes it.
static SEGMENT: OnceLock<Segment> = OnceLock::new();

/// Raw connection string from runtime env first (dev/E2E builds only — `dev_env`; a shipped build
/// must not let the environment choose where its reports go), then the compile-time embedded value
/// (official builds). Cached. `None`/blank ⇒ telemetry disabled everywhere.
fn raw_connection() -> Option<String> {
    static CACHE: OnceLock<Option<String>> = OnceLock::new();
    CACHE
        .get_or_init(|| {
            chosen(
                crate::dev_env::var(ENV_VAR),
                option_env!("TEXTREE_TELEMETRY_CONNECTION"),
            )
        })
        .clone()
}

/// The first of the two that says anything. A release built without the secret embeds an empty
/// string, not nothing — that is "off" as well.
fn chosen(runtime: Option<String>, embedded: Option<&str>) -> Option<String> {
    let said = |s: &String| !s.trim().is_empty();
    runtime
        .filter(said)
        .or_else(|| embedded.map(str::to_string).filter(said))
}

/// The variable the AI helper is told its reports folder in — this process's own `reports`
/// folder, so the helper's failures are one more segment of the same stream, verified against the
/// same registry and sent from here. The helper never picks a folder, and never sends.
pub const HOST_REPORTS_VAR: &str = "TEXTREE_REPORTS_DIR";

/// Where this process keeps its reports, under the app's log folder.
pub fn reports_dir(log_dir: &Path) -> std::path::PathBuf {
    log_dir.join("reports")
}

/// Where this launch keeps what it needs to send, once [`start`] has run.
struct Place {
    reports: PathBuf,
    answer: PathBuf,
}
static PLACE: OnceLock<Place> = OnceLock::new();

/// Whether sending is allowed right now. Off until a yes is read or given, and off again at once
/// when the person turns it off, so a send under way stops at its next step.
static ALLOWED: AtomicBool = AtomicBool::new(false);

/// Where this build would send, when it carries a connection string that names a place.
fn sink() -> Option<Sink> {
    let connection = raw_connection()?;
    Sink::parse(&connection).or_else(|| loopback_sink(&connection))
}

/// In a development or test build, a connection string may also name a receiver on this machine
/// over plain `http`, so a run can be watched without a real resource.
fn loopback_sink(connection: &str) -> Option<Sink> {
    if !cfg!(debug_assertions) {
        return None;
    }
    let (plain, secure) = ("http://127.0.0.1:", "https://127.0.0.1:");
    let mut sink = Sink::parse(&connection.replace(plain, secure))?;
    sink.track_url = sink
        .track_url
        .strip_prefix(secure)
        .map(|rest| format!("{plain}{rest}"))?;
    Some(sink)
}

/// Starts recording failures into `log_dir`, and — when this build can send and the person has
/// said yes (`answer` is where that is kept) — sends in the background what earlier launches
/// recorded and could not send, and this launch's `app.launch`. Until they have answered, nothing
/// is sent. Never blocks and never fails: telemetry that cannot work stays quiet.
pub fn start(log_dir: &Path, answer: Option<PathBuf>) {
    let dir = reports_dir(log_dir);
    // An earlier release kept one `reports.jsonl`; it joins the folder (and, like everything there, is
    // sent only if it was recorded after sending was first on).
    let _ = adopt(
        &dir,
        &log_dir.join("reports.jsonl"),
        &log_dir.join("reports.sent"),
    );
    // Before this launch writes or sends anything: the folder is evidence, not an archive.
    let _ = tidy(&dir, MAX_STREAM_BYTES);
    if let Ok(segment) = Segment::open(&dir) {
        let _ = REPORTER.set(Reporter::new(segment.file()));
        let _ = SEGMENT.set(segment);
    }

    // Without a place to keep the answer there is no yes, so nothing is sent.
    let Some(answer) = answer else { return };
    let said = answer::read(&answer);
    let place = PLACE.get_or_init(|| Place {
        reports: dir,
        answer,
    });
    if sink().is_some() && settle(&place.reports, said).unwrap_or(false) {
        send_in_background(place);
    }
}

/// Brings the reports folder in line with what the person said, and returns whether to send.
///
/// - Yes: what was recorded while nothing was to be sent is passed over, then sending goes on.
/// - No: the mark goes, so a later yes passes over everything recorded until then.
/// - No answer: nothing is sent, but failures recorded from here on may be, once they say yes —
///   a first launch that goes wrong is what the reports are for.
fn settle(reports: &Path, said: Option<bool>) -> std::io::Result<bool> {
    if said == Some(false) {
        match std::fs::remove_file(reports.join(SENDING_MARK)) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e),
            _ => return Ok(false),
        }
    }
    forgo_before_sending(reports)?;
    Ok(said == Some(true))
}

/// Sends this launch's `app.launch` and what is recorded and not yet sent. Once per launch: turned
/// off and on again, the rest waits for the next one.
fn send_in_background(place: &'static Place) {
    static STARTED: AtomicBool = AtomicBool::new(false);
    ALLOWED.store(true, Ordering::SeqCst);
    let Some(sink) = sink() else { return };
    if STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    // Transparency: what is sent is named in the app's own log, rather than leaving unannounced.
    log::info!(
        "[telemetry] sending app.launch and the failures recorded in {}",
        place.reports.display()
    );
    let _ = std::thread::Builder::new().spawn(move || {
        let agent = Sink::agent();
        let body = envelope::launch_envelope(
            &LaunchEvent,
            &sink.instrumentation_key,
            &EnvFacts::current(),
            &envelope::format_rfc3339_utc(now_secs()),
        );
        if ALLOWED.load(Ordering::SeqCst) {
            let _ = agent
                .post(&sink.track_url)
                .send_json(serde_json::json!([body]));
        }
        if ALLOWED.load(Ordering::SeqCst) {
            let _ = sink.send_pending(&agent, &REGISTRY, &place.reports);
        }
    });
}

/// Diagnostics as the screen shows them.
#[derive(Debug, PartialEq, Eq, serde::Serialize)]
pub struct Diagnostics {
    /// Whether this build can send any. When not, there is nothing to ask or to turn off.
    pub available: bool,
    /// What the person said; `None` until they have been told and answered.
    pub send: Option<bool>,
}

pub fn diagnostics() -> Diagnostics {
    Diagnostics {
        available: sink().is_some() && PLACE.get().is_some(),
        send: PLACE.get().and_then(|p| answer::read(&p.answer)),
    }
}

/// Keeps the person's answer and acts on it at once: a yes starts sending, a no stops it. An error
/// means the answer was not kept; after a no, this launch sends nothing more even so.
pub fn set_diagnostics(send: bool) -> std::io::Result<Diagnostics> {
    static TURN: Mutex<()> = Mutex::new(());
    let _turn = TURN.lock().unwrap_or_else(|p| p.into_inner());
    let place = PLACE
        .get()
        .ok_or_else(|| std::io::Error::other("diagnostics are not available"))?;
    if !send {
        ALLOWED.store(false, Ordering::SeqCst);
    }
    answer::write(&place.answer, send)?;
    match settle(&place.reports, Some(send)) {
        Ok(true) => send_in_background(place),
        // Kept as a no already; the next launch brings the folder in line.
        Ok(false) => {}
        Err(_) if !send => {}
        Err(e) => return Err(e),
    }
    Ok(diagnostics())
}

/// The file in the reports folder that says sending has been on since the time it holds.
const SENDING_MARK: &str = "sending-since";

/// When sending comes on, counts every report already in `dir` as sent without sending it: a
/// failure recorded while nothing was sent (an earlier release, a build without a connection
/// string, or while the person had it turned off) was recorded under the promise that nothing
/// leaves, and it does not leave later because sending was turned on. While the mark stands, later
/// launches send as usual. Returns whether this call was the one that passed over them; an error means `dir` could not be read or marked, and nothing should be
/// sent.
fn forgo_before_sending(dir: &Path) -> std::io::Result<bool> {
    let mark = dir.join(SENDING_MARK);
    if mark.exists() {
        return Ok(false);
    }
    for segment in segments(dir)? {
        let bytes = std::fs::read(&segment.file)?;
        let whole = bytes.iter().rposition(|&b| b == b'\n').map_or(0, |i| i + 1);
        mark_sent(&segment.sent, whole)?;
    }
    std::fs::write(&mark, now_secs().to_string())?;
    Ok(true)
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// A panic, by where it happened in our own source — never its payload. `location` is the panic's
/// `file:line:column`; a location outside our source (a dependency's, which is an absolute path
/// into the build machine's registry) is left out of the report.
pub fn panic_report(location: &str) -> Report {
    Report::new(&SHELL, "Panic", location, VERSION)
}

/// The default notes folder could not be made: the OS error number only, never the message.
pub fn vault_open_failed_report(os_error_code: Option<i32>) -> Report {
    match os_error_code {
        Some(code) => SHELL.report(
            "VaultOpenFailed",
            "",
            VERSION,
            &[("os_error_code", &code.to_string())],
        ),
        None => SHELL.report("VaultOpenFailed", "", VERSION, &[]),
    }
}

/// Records a failure, once per kind and place per launch. Never blocks on the network and never
/// fails: it only appends a line to a file, and a failure to do even that is dropped.
pub fn record(report: Report) {
    if let Some(reporter) = REPORTER.get() {
        let _ = reporter.record(report);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_build_without_the_secret_sends_nothing() {
        assert_eq!(chosen(None, None), None);
        assert_eq!(chosen(None, Some("")), None);
        assert_eq!(chosen(None, Some(" \n")), None);
        assert_eq!(chosen(Some(String::new()), Some("")), None);
    }

    #[test]
    fn a_blank_variable_does_not_hide_the_embedded_connection() {
        assert_eq!(
            chosen(Some(" ".into()), Some("built")).as_deref(),
            Some("built")
        );
        assert_eq!(
            chosen(Some("dev".into()), Some("built")).as_deref(),
            Some("dev")
        );
    }

    #[test]
    fn a_panic_in_our_source_keeps_its_place_and_nothing_else() {
        let r = panic_report("src\\commands.rs:42:9");
        assert_eq!(r.kind, "Panic");
        assert_eq!(r.layer, "textree-desktop");
        assert_eq!(r.frames, vec!["commands.rs:42:9".to_string()]);
    }

    #[test]
    fn a_panic_outside_our_source_carries_no_path() {
        let r = panic_report(
            // forbidden-tokens: allow absolute-path — the test is that a registry path never leaves the machine
            "C:\\Users\\someone\\.cargo\\registry\\src\\index.crates.io-0\\dep-1.0.0\\src\\lib.rs:7:1",
        );
        assert!(r.frames.is_empty(), "{:?}", r.frames);
        let json = serde_json::to_string(&r).unwrap();
        assert!(
            !json.contains("someone") && !json.contains("registry"),
            "{json}"
        );
    }

    #[test]
    fn a_folder_that_cannot_be_made_carries_only_its_error_number() {
        let r = vault_open_failed_report(Some(3));
        assert_eq!(r.kind, "VaultOpenFailed");
        assert!(r.frames.is_empty());
        assert_eq!(
            r.details.get("os_error_code").map(String::as_str),
            Some("3")
        );
        assert!(vault_open_failed_report(None).details.is_empty());
    }

    /// Once started, a failure is a line in the file the person can read; the same failure twice in
    /// one launch is one line. (The only test that calls `start`: the reporter is set once per
    /// process.)
    #[test]
    fn after_start_a_failure_is_one_line_in_the_reports_file() {
        let dir = tempfile::tempdir().unwrap();
        start(dir.path(), None);
        record(vault_open_failed_report(Some(5)));
        record(vault_open_failed_report(Some(5)));
        let segment = std::fs::read_dir(dir.path().join("reports"))
            .unwrap()
            .map(|e| e.unwrap().path())
            .find(|p| p.extension().is_some_and(|e| e == "jsonl"))
            .expect("this launch's segment");
        let lines = std::fs::read_to_string(segment).unwrap();
        assert_eq!(lines.lines().count(), 1, "{lines}");
        assert!(
            lines.contains("\"VaultOpenFailed\"") && lines.contains("\"os_error_code\":\"5\""),
            "{lines}"
        );
    }

    /// Reports recorded before sending was first on are never sent; one recorded after is, and
    /// the first launch's mark keeps later launches from forgoing anything.
    #[test]
    fn reports_recorded_before_sending_was_on_stay_on_the_device() {
        let dir = tempfile::tempdir().unwrap();
        let reports = dir.path().join("reports");
        let earlier = Segment::open(&reports).unwrap();
        Reporter::new(earlier.file())
            .record(vault_open_failed_report(Some(2)))
            .unwrap();
        assert_eq!(unsent(&reports), 1);

        assert!(
            forgo_before_sending(&reports).unwrap(),
            "the first launch that sends"
        );
        assert_eq!(unsent(&reports), 0, "recorded before sending was on");

        Reporter::new(earlier.file())
            .record(panic_report("src/lib.rs:1:1"))
            .unwrap();
        assert!(!forgo_before_sending(&reports).unwrap(), "only once");
        assert_eq!(unsent(&reports), 1, "recorded after sending was on");
    }

    fn unsent(reports: &Path) -> usize {
        segments(reports)
            .unwrap()
            .iter()
            .flat_map(|s| {
                tauri_kit_diagnostics::pending_reports(&REGISTRY, &s.file, &s.sent).unwrap()
            })
            .map(|p| p.items.len())
            .sum()
    }

    /// Nothing goes out before the person has answered, yet what went wrong on that first launch
    /// is there to send once they say yes.
    #[test]
    fn nothing_is_sent_before_an_answer_but_the_first_launch_s_failure_is_kept_for_a_yes() {
        let dir = tempfile::tempdir().unwrap();
        let segment = Segment::open(dir.path()).unwrap();
        let reporter = Reporter::new(segment.file());
        reporter.record(vault_open_failed_report(Some(2))).unwrap(); // an earlier build's

        assert!(!settle(dir.path(), None).unwrap());
        // A new launch's reporter: one launch records a failure of one kind and place once.
        Reporter::new(segment.file())
            .record(vault_open_failed_report(Some(5)))
            .unwrap();
        assert!(!settle(dir.path(), None).unwrap(), "still no answer");

        assert!(settle(dir.path(), Some(true)).unwrap());
        assert_eq!(
            unsent(dir.path()),
            1,
            "this launch's, not the earlier one's"
        );
    }

    /// Turned off, nothing is sent; what was recorded meanwhile is not sent when it is on again.
    #[test]
    fn what_was_recorded_while_off_is_never_sent() {
        let dir = tempfile::tempdir().unwrap();
        let segment = Segment::open(dir.path()).unwrap();
        let reporter = Reporter::new(segment.file());
        assert!(settle(dir.path(), Some(true)).unwrap());

        assert!(!settle(dir.path(), Some(false)).unwrap());
        assert!(!settle(dir.path(), Some(false)).unwrap(), "a later launch");
        reporter.record(vault_open_failed_report(Some(5))).unwrap();

        assert!(settle(dir.path(), Some(true)).unwrap());
        assert_eq!(unsent(dir.path()), 0);
        reporter.record(panic_report("src/lib.rs:1:1")).unwrap();
        assert!(settle(dir.path(), Some(true)).unwrap(), "the next launch");
        assert_eq!(unsent(dir.path()), 1, "recorded while on");
    }

    #[test]
    fn a_receiver_on_this_machine_may_be_named_over_plain_http_only_there() {
        let named = |e: &str| loopback_sink(&format!("InstrumentationKey=k;IngestionEndpoint={e}"));
        assert_eq!(
            named("http://127.0.0.1:9/").unwrap().track_url,
            "http://127.0.0.1:9/v2.1/track"
        );
        assert!(named("http://example.com/").is_none());
    }

    /// A report the AI helper writes (its own test writes the same line — `FailureReportsTests`)
    /// verifies against this registry, so it is sent with the shell's own.
    #[test]
    fn a_report_of_the_ai_helper_verifies_against_the_registry() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("host.jsonl");
        std::fs::copy("src/telemetry/host-report.golden.jsonl", &file).unwrap();
        let pending =
            tauri_kit_diagnostics::pending_reports(&REGISTRY, &file, &dir.path().join("host.sent"))
                .unwrap();
        let reports: Vec<_> = pending.into_iter().flat_map(|p| p.items).collect();
        assert_eq!(reports.len(), 1);
        assert_eq!(reports[0].layer, "textree-host");
        assert_eq!(
            reports[0].details.get("event").map(String::as_str),
            Some("model.download.failed")
        );
    }

    /// The notice on the first start says no location is sent. The service derives one from the
    /// connection's address unless the item carries this tag, so a failure report must carry it too.
    #[test]
    fn a_failure_report_is_sent_without_a_location() {
        let sink =
            Sink::parse("InstrumentationKey=k;IngestionEndpoint=https://example.com/").unwrap();
        let item = sink.envelope(&panic_report("src/lib.rs:1:1"));
        assert_eq!(item["tags"]["ai.location.ip"], "0.0.0.0");
    }

    /// Sends this launch's event and a recorded failure to a real Application Insights resource:
    /// `TEXTREE_TELEMETRY_CONNECTION=… cargo test --lib reaches_application_insights -- --ignored`.
    #[test]
    #[ignore = "needs an Application Insights resource"]
    fn reaches_application_insights() {
        let sink = Sink::parse(&std::env::var(ENV_VAR).unwrap()).expect("a connection string");
        let dir = tempfile::tempdir().unwrap();
        let reports = dir.path().join("reports");
        let segment = Segment::open(&reports).unwrap();
        Reporter::new(segment.file())
            .record(panic_report("src/lib.rs:1:1"))
            .unwrap();
        let agent = Sink::agent();
        let body = envelope::launch_envelope(
            &LaunchEvent,
            &sink.instrumentation_key,
            &EnvFacts::current(),
            &envelope::format_rfc3339_utc(now_secs()),
        );
        let answer = agent
            .post(&sink.track_url)
            .send_json(serde_json::json!([body]))
            .unwrap();
        assert_eq!(answer.status(), 200);
        assert_eq!(sink.send_pending(&agent, &REGISTRY, &reports).unwrap(), 1);
    }
}
