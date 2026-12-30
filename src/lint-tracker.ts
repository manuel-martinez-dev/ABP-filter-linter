export class LintTracker {
  private readonly versions = new Map<string, number>();

  run(uri: string, version: number, force: boolean, lint: () => void): void {
    if (!force && this.versions.get(uri) === version) return;
    this.versions.delete(uri);
    lint();
    this.versions.set(uri, version);
  }

  forget(uri: string): void {
    this.versions.delete(uri);
  }
}
