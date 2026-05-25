import * as vscode from 'vscode';

export interface Note {
	id: string;
	uri: string;
	line: number;
	text: string;
	createdAt: number;
}

export class NoteTreeProvider implements vscode.TreeDataProvider<Note> {
	private _onDidChangeTreeData = new vscode.EventEmitter<Note | undefined>();
	readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

	private notes: Note[] = [];

	refresh(): void {
		this._onDidChangeTreeData.fire(undefined);
	}

	setNotes(notes: Note[]): void {
		this.notes = notes;
		this.refresh();
	}

	getTreeItem(note: Note): vscode.TreeItem {
		const fileName = note.uri.split('/').pop() ?? note.uri;
		const treeItem = new vscode.TreeItem(note.text.slice(0, 60), vscode.TreeItemCollapsibleState.None);
		treeItem.description = `${fileName}:${note.line + 1}`;
		treeItem.tooltip = `${note.text}\n${new Date(note.createdAt).toLocaleString()}`;
		treeItem.contextValue = 'note';
		treeItem.command = {
			command: 'codemarker.goToNote',
			title: 'Go to Note',
			arguments: [note],
		};
		return treeItem;
	}

	getChildren(element?: Note): vscode.ProviderResult<Note[]> {
		if (element) { return []; }
		return this.notes;
	}
}
