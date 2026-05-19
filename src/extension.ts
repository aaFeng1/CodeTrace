import * as vscode from 'vscode';

const decorationType = vscode.window.createTextEditorDecorationType({
	backgroundColor: 'rgba(255, 255, 0, 0.2)',
	border: '1px solid rgba(255, 200, 0, 0.5)',
	borderRadius: '2px',
});

// Track marked ranges per editor URI
const markedRanges = new Map<string, vscode.Range[]>();

function markSelection(editor: vscode.TextEditor) {
	const ranges = markedRanges.get(editor.document.uri.toString()) ?? [];

	for (const sel of editor.selections) {
		if (!sel.isEmpty) {
			ranges.push(sel);
		}
	}

	markedRanges.set(editor.document.uri.toString(), ranges);
	editor.setDecorations(decorationType, ranges);
}

function clearSelection(editor: vscode.TextEditor) {
	const uri = editor.document.uri.toString();
	const ranges = markedRanges.get(uri);
	if (!ranges || ranges.length === 0) {
		vscode.window.showInformationMessage('No marked ranges in this file.');
		return;
	}

	// Remove ranges that overlap with any current selection
	const newRanges = ranges.filter(marked =>
		!editor.selections.some(sel => !sel.isEmpty && marked.intersection(sel))
	);

	if (newRanges.length === ranges.length) {
		vscode.window.showInformationMessage('No marked range overlaps with the current selection.');
		return;
	}

	markedRanges.set(uri, newRanges);
	editor.setDecorations(decorationType, newRanges);
}

export function activate(context: vscode.ExtensionContext) {
	context.subscriptions.push(
		vscode.commands.registerCommand('codemarker.markSelection', () => {
			const editor = vscode.window.activeTextEditor;
			if (!editor) {
				return;
			}
			markSelection(editor);
		}),

		vscode.commands.registerCommand('codemarker.clearSelection', () => {
			const editor = vscode.window.activeTextEditor;
			if (!editor) {
				return;
			}
			clearSelection(editor);
		}),
	);

	// Reapply decorations when switching editors
	context.subscriptions.push(
		vscode.window.onDidChangeActiveTextEditor(editor => {
			if (editor) {
				const ranges = markedRanges.get(editor.document.uri.toString()) ?? [];
				editor.setDecorations(decorationType, ranges);
			}
		}),
	);
}

export function deactivate() {}
