// Diagnostics as this device has them set — one copy, read by the first-start notice and Settings,
// so answering in one is seen in the other. The answer is kept by the app itself (it is read before
// the window exists), not in the web view's storage.
import { diagnosticsStatus, setDiagnostics, type Diagnostics } from "./ipc";

class DiagnosticsState {
  now = $state<Diagnostics | null>(null);
  error = $state<string | null>(null);
  busy = $state(false);

  async load(): Promise<void> {
    try {
      this.now = await diagnosticsStatus();
    } catch {
      this.now = null; // nothing is known, so nothing is claimed
    }
  }

  async set(send: boolean): Promise<void> {
    this.busy = true;
    this.error = null;
    try {
      this.now = await setDiagnostics(send);
    } catch (e) {
      this.error = `Your choice could not be saved: ${e instanceof Error ? e.message : String(e)}`;
    } finally {
      this.busy = false;
    }
  }
}

export const diagnostics = new DiagnosticsState();
