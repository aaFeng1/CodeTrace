import * as vscode from 'vscode';

const STATE_KEY = 'markedIntervals';

interface MarkedInterval {
	range: vscode.Range;
	createdAt: number;
}

interface SerializedInterval {
	sl: number; sc: number;
	el: number; ec: number;
	t: number;
}

const decorationType = vscode.window.createTextEditorDecorationType({
	backgroundColor: 'rgba(100, 140, 200, 0.1)',
	border: '1px solid rgba(100, 140, 200, 0.8)',
	borderRadius: '2px',
});

const markedIntervals = new Map<string, MarkedInterval[]>();
let showMarks = true;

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
	for (const [uri, intervals] of markedIntervals) {
		data[uri] = intervals.map(mi => ({
			sl: mi.range.start.line, sc: mi.range.start.character,
			el: mi.range.end.line, ec: mi.range.end.character,
			t: mi.createdAt,
		}));
	}
	return data;
}

function deserialize(data: Record<string, SerializedInterval[]>): void {
	for (const [uri, intervals] of Object.entries(data)) {
		markedIntervals.set(uri, intervals.map(
			r => ({ range: new vscode.Range(r.sl, r.sc, r.el, r.ec), createdAt: r.t })
		));
	}
}

function applyDecorations(editor: vscode.TextEditor) {
	if (!showMarks) {
		editor.setDecorations(decorationType, []);
		return;
	}
	const intervals = markedIntervals.get(editor.document.uri.toString()) ?? [];
	editor.setDecorations(decorationType, intervals.map(mi => mi.range));
}

function markSelection(editor: vscode.TextEditor) {
	const uri = editor.document.uri.toString();
	let intervals = markedIntervals.get(uri) ?? [];

	for (const sel of editor.selections) {
		if (sel.isEmpty) { continue; }

		let mergedStart = sel.start;
		let mergedEnd = sel.end;
		let mergedCreatedAt = Date.now();
		const remaining: MarkedInterval[] = [];

		for (const mi of intervals) {
			if (touchesOrOverlaps(mi.range, sel)) {
				mergedStart = posMin(mergedStart, mi.range.start);
				mergedEnd = posMax(mergedEnd, mi.range.end);
				mergedCreatedAt = Math.min(mergedCreatedAt, mi.createdAt);
			} else {
				remaining.push(mi);
			}
		}

		remaining.push({
			range: new vscode.Range(mergedStart, mergedEnd),
			createdAt: mergedCreatedAt,
		});
		remaining.sort((a, b) => a.range.start.compareTo(b.range.start));
		intervals = remaining;
	}

	markedIntervals.set(uri, intervals);
	applyDecorations(editor);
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
	const result: MarkedInterval[] = [];

	for (const mi of intervals) {
		let parts: MarkedInterval[] = [mi];

		for (const sel of sels) {
			const nextParts: MarkedInterval[] = [];
			for (const part of parts) {
				if (sel.end.compareTo(part.range.start) <= 0 || sel.start.compareTo(part.range.end) >= 0) {
					nextParts.push(part);
				} else {
					changed = true;
					if (part.range.start.isBefore(sel.start)) {
						nextParts.push({
							range: new vscode.Range(part.range.start, sel.start),
							createdAt: part.createdAt,
						});
					}
					if (sel.end.isBefore(part.range.end)) {
						nextParts.push({
							range: new vscode.Range(sel.end, part.range.end),
							createdAt: part.createdAt,
						});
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
	applyDecorations(editor);
}

function clearAllInFile(editor: vscode.TextEditor) {
	const uri = editor.document.uri.toString();
	if (!markedIntervals.has(uri)) {
		vscode.window.showInformationMessage('No marked ranges in this file.');
		return;
	}
	markedIntervals.delete(uri);
	applyDecorations(editor);
	vscode.window.showInformationMessage('All marks cleared in this file.');
}

function goToNextMark(editor: vscode.TextEditor) {
	const uri = editor.document.uri.toString();
	const intervals = markedIntervals.get(uri);
	if (!intervals || intervals.length === 0) { return; }

	const cursor = editor.selection.active;
	for (const mi of intervals) {
		if (mi.range.start.isAfter(cursor)) {
			editor.selection = new vscode.Selection(mi.range.start, mi.range.start);
			editor.revealRange(mi.range);
			return;
		}
	}
	// wrap
	const first = intervals[0];
	editor.selection = new vscode.Selection(first.range.start, first.range.start);
	editor.revealRange(first.range);
}

function goToPrevMark(editor: vscode.TextEditor) {
	const uri = editor.document.uri.toString();
	const intervals = markedIntervals.get(uri);
	if (!intervals || intervals.length === 0) { return; }

	const cursor = editor.selection.active;
	for (let i = intervals.length - 1; i >= 0; i--) {
		if (intervals[i].range.start.isBefore(cursor)) {
			editor.selection = new vscode.Selection(intervals[i].range.start, intervals[i].range.start);
			editor.revealRange(intervals[i].range);
			return;
		}
	}
	// wrap
	const last = intervals[intervals.length - 1];
	editor.selection = new vscode.Selection(last.range.start, last.range.start);
	editor.revealRange(last.range);
}

function toggleMarks() {
	showMarks = !showMarks;
	for (const editor of vscode.window.visibleTextEditors) {
		applyDecorations(editor);
	}
	vscode.window.showInformationMessage(showMarks ? 'Marks shown' : 'Marks hidden');
}

export function activate(context: vscode.ExtensionContext) {
	const saved = context.globalState.get<Record<string, SerializedInterval[]>>(STATE_KEY);
	if (saved) {
		deserialize(saved);
	}

	function persist() {
		context.globalState.update(STATE_KEY, serialize());
	}

	function withEditor(fn: (editor: vscode.TextEditor) => void) {
		const editor = vscode.window.activeTextEditor;
		if (!editor) { return; }
		fn(editor);
	}

	context.subscriptions.push(
		vscode.commands.registerCommand('codemarker.markSelection', () => {
			withEditor(editor => { markSelection(editor); persist(); });
		}),
		vscode.commands.registerCommand('codemarker.clearSelection', () => {
			withEditor(editor => { clearSelection(editor); persist(); });
		}),
		vscode.commands.registerCommand('codemarker.clearAll', () => {
			withEditor(editor => { clearAllInFile(editor); persist(); });
		}),
		vscode.commands.registerCommand('codemarker.nextMark', () => {
			withEditor(editor => { goToNextMark(editor); });
		}),
		vscode.commands.registerCommand('codemarker.prevMark', () => {
			withEditor(editor => { goToPrevMark(editor); });
		}),
		vscode.commands.registerCommand('codemarker.toggleMarks', () => {
			toggleMarks();
		}),
	);

	context.subscriptions.push(
		vscode.window.onDidChangeActiveTextEditor(editor => {
			if (editor) { applyDecorations(editor); }
		}),
	);


}

export function deactivate() {}
