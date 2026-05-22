import * as vscode from 'vscode';

const STATE_KEY = 'markedIntervals';

interface SerializedInterval {
	sl: number; sc: number;
	el: number; ec: number;
}

const decorationType = vscode.window.createTextEditorDecorationType({
	backgroundColor: 'rgba(100, 140, 200, 0.1)',
	border: '1px solid rgba(100, 140, 200, 0.8)',
	borderRadius: '2px',
});

// Disjoint, sorted intervals per file URI
const markedIntervals = new Map<string, vscode.Range[]>();

function posMin(a: vscode.Position, b: vscode.Position): vscode.Position {
	return a.compareTo(b) <= 0 ? a : b;
}

function posMax(a: vscode.Position, b: vscode.Position): vscode.Position {
	return a.compareTo(b) >= 0 ? a : b;
}

function touchesOrOverlaps(a: vscode.Range, b: vscode.Range): boolean {
	return !a.end.isBefore(b.start) && !b.end.isBefore(a.start);
}

function serialize(): Record<string, SerializedInterval[]> {
	const data: Record<string, SerializedInterval[]> = {};
	for (const [uri, ranges] of markedIntervals) {
		data[uri] = ranges.map(r => ({
			sl: r.start.line, sc: r.start.character,
			el: r.end.line, ec: r.end.character,
		}));
	}
	return data;
}

function deserialize(data: Record<string, SerializedInterval[]>): void {
	for (const [uri, ranges] of Object.entries(data)) {
		markedIntervals.set(uri, ranges.map(
			r => new vscode.Range(r.sl, r.sc, r.el, r.ec)
		));
	}
}

function markSelection(editor: vscode.TextEditor) {
	const uri = editor.document.uri.toString();
	let intervals = markedIntervals.get(uri) ?? [];

	for (const sel of editor.selections) {
		if (sel.isEmpty) { continue; }

		let mergedStart = sel.start;
		let mergedEnd = sel.end;
		const remaining: vscode.Range[] = [];

		for (const interval of intervals) {
			if (touchesOrOverlaps(interval, sel)) {
				mergedStart = posMin(mergedStart, interval.start);
				mergedEnd = posMax(mergedEnd, interval.end);
			} else {
				remaining.push(interval);
			}
		}

		remaining.push(new vscode.Range(mergedStart, mergedEnd));
		remaining.sort((a, b) => a.start.compareTo(b.start));
		intervals = remaining;
	}

	markedIntervals.set(uri, intervals);
	editor.setDecorations(decorationType, intervals);
}

function clearSelection(editor: vscode.TextEditor) {
	const uri = editor.document.uri.toString();
	const intervals = markedIntervals.get(uri);
	if (!intervals || intervals.length === 0) {
		vscode.window.showInformationMessage('No marked ranges in this file.');
		return;
	}

	const sels = editor.selections.filter(s => !s.isEmpty);
	if (sels.length === 0) { return; }

	let changed = false;
	const result: vscode.Range[] = [];

	for (const interval of intervals) {
		let parts = [interval];

		for (const sel of sels) {
			const nextParts: vscode.Range[] = [];
			for (const part of parts) {
				if (sel.end.compareTo(part.start) <= 0 || sel.start.compareTo(part.end) >= 0) {
					nextParts.push(part);
				} else {
					changed = true;
					if (part.start.isBefore(sel.start)) {
						nextParts.push(new vscode.Range(part.start, sel.start));
					}
					if (sel.end.isBefore(part.end)) {
						nextParts.push(new vscode.Range(sel.end, part.end));
					}
				}
			}
			parts = nextParts;
		}

		result.push(...parts);
	}

	if (!changed) {
		vscode.window.showInformationMessage('No marked range overlaps with the current selection.');
		return;
	}

	markedIntervals.set(uri, result);
	editor.setDecorations(decorationType, result);
}

export function activate(context: vscode.ExtensionContext) {
	// Restore persisted intervals
	const saved = context.globalState.get<Record<string, SerializedInterval[]>>(STATE_KEY);
	if (saved) {
		deserialize(saved);
	}

	function persist() {
		context.globalState.update(STATE_KEY, serialize());
	}

	context.subscriptions.push(
		vscode.commands.registerCommand('codemarker.markSelection', () => {
			const editor = vscode.window.activeTextEditor;
			if (!editor) { return; }
			markSelection(editor);
			persist();
		}),
		vscode.commands.registerCommand('codemarker.clearSelection', () => {
			const editor = vscode.window.activeTextEditor;
			if (!editor) { return; }
			clearSelection(editor);
			persist();
		}),
	);

	context.subscriptions.push(
		vscode.window.onDidChangeActiveTextEditor(editor => {
			if (editor) {
				const ranges = markedIntervals.get(editor.document.uri.toString()) ?? [];
				editor.setDecorations(decorationType, ranges);
			}
		}),
	);
}

export function deactivate() {}
