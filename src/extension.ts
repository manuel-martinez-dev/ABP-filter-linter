import * as vscode from 'vscode';
import { parseLine, isAbpDocument } from './parser';
import { lintRawLine } from './validators/lint-line';
import { buildDuplicateKey } from './validators/syntax';
import { toDiagnostic } from './diagnostics';
import { LintTracker } from './lint-tracker';

const COLLECTION_NAME = 'abp-filter-linter';

export function activate(context: vscode.ExtensionContext) {
  const collection = vscode.languages.createDiagnosticCollection(COLLECTION_NAME);

  const errorLineDecoration = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: 'rgba(255, 0, 0, 0.08)',
    overviewRulerColor: 'rgba(255, 0, 0, 0.6)',
    overviewRulerLane: vscode.OverviewRulerLane.Right,
  });

  const warningLineDecoration = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: 'rgba(255, 200, 0, 0.07)',
    overviewRulerColor: 'rgba(255, 200, 0, 0.6)',
    overviewRulerLane: vscode.OverviewRulerLane.Right,
  });

  context.subscriptions.push(collection, errorLineDecoration, warningLineDecoration);

  const debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const tracker = new LintTracker();

  function applyDecorations(editor: vscode.TextEditor) {
    const diags = collection.get(editor.document.uri) ?? [];
    const errorRanges = diags
      .filter(d => d.severity === vscode.DiagnosticSeverity.Error)
      .map(d => d.range);
    const warningRanges = diags
      .filter(d => d.severity === vscode.DiagnosticSeverity.Warning)
      .map(d => d.range);
    editor.setDecorations(errorLineDecoration, errorRanges);
    editor.setDecorations(warningLineDecoration, warningRanges);
  }

  const publish = (doc: vscode.TextDocument) => {
    const lines = doc.getText().split(/\r?\n/); // strip \r so CRLF files don't trigger false space errors

    if (!isAbpDocument(lines)) {
      collection.delete(doc.uri);
      for (const editor of vscode.window.visibleTextEditors) {
        if (editor.document.uri.toString() === doc.uri.toString()) {
          editor.setDecorations(errorLineDecoration, []);
          editor.setDecorations(warningLineDecoration, []);
        }
      }
      return;
    }

    const diagnostics: vscode.Diagnostic[] = [];
    const seen = new Map<string, number>();

    for (let i = 0; i < lines.length; i++) {
      const parsed = parseLine(lines[i], i);
      if (parsed.type === 'comment' || parsed.type === 'unknown') continue;

      for (const r of lintRawLine(lines[i], i, parsed)) {
        diagnostics.push(toDiagnostic(r, i, doc));
      }

      // duplicate detection (merged into primary pass)
      const key = buildDuplicateKey(parsed);
      if (key !== null) {
        if (seen.has(key)) {
          const range = new vscode.Range(i, 0, i, lines[i].length);
          const diag = new vscode.Diagnostic(range, 'Duplicate filter', vscode.DiagnosticSeverity.Warning);
          diag.source = 'abp-filter-linter';
          diagnostics.push(diag);
        } else {
          seen.set(key, i);
        }
      }
    }

    collection.set(doc.uri, diagnostics);

    for (const editor of vscode.window.visibleTextEditors) {
      if (editor.document.uri.toString() === doc.uri.toString()) {
        applyDecorations(editor);
      }
    }
  };

  const lint = (doc: vscode.TextDocument, force = false) => {
    if (doc.languageId !== 'plaintext' || !doc.uri.fsPath.endsWith('.txt')) return;
    tracker.run(doc.uri.toString(), doc.version, force, () => publish(doc));
  };

  context.subscriptions.push(
    vscode.workspace.onDidOpenTextDocument(doc => lint(doc)),
    vscode.workspace.onDidChangeTextDocument(e => {
      const key = e.document.uri.toString();
      clearTimeout(debounceTimers.get(key));
      debounceTimers.set(key, setTimeout(() => lint(e.document), 300));
    }),
    vscode.workspace.onDidCloseTextDocument(doc => {
      const key = doc.uri.toString();
      clearTimeout(debounceTimers.get(key));
      debounceTimers.delete(key);
      tracker.forget(key);
    }),
    vscode.workspace.onDidDeleteFiles(e => {
      for (const file of e.files) {
        const key = file.toString();
        clearTimeout(debounceTimers.get(key));
        debounceTimers.delete(key);
        tracker.forget(key);
        collection.delete(file);
      }
    }),
    vscode.window.onDidChangeActiveTextEditor(editor => {
      if (editor) applyDecorations(editor);
    }),
  );

  vscode.workspace.textDocuments.forEach(doc => { try { lint(doc); } catch (e) { console.error(e); } });

  context.subscriptions.push(
    vscode.commands.registerCommand('abp-filter-linter.lintWorkspace', async () => {
      const uris = await vscode.workspace.findFiles('**/*.txt', '**/node_modules/**');
      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: 'Linting workspace .txt files…', cancellable: false },
        async () => {
          const open = new Set(vscode.workspace.textDocuments.map(d => d.uri.toString()));
          for (const uri of uris) {
            const doc = await vscode.workspace.openTextDocument(uri);
            lint(doc, open.has(uri.toString()));
          }
        }
      );
    })
  );
}

export function deactivate() {}
