# Code Marker

Track your reading progress through large codebases with marks and pins.

## Features

### Mark & Highlight

| Shortcut | Action |
|----------|--------|
| `Alt+Shift+M` | Mark selected code as read |
| `Alt+Shift+U` | Clear marks in selection |
| `Alt+Shift+N` | Jump to next mark |
| `Alt+Shift+P` | Jump to previous mark |

- Marks are character-level — clearing part of a mark splits it
- Adjacent marks auto-merge
- Three colors by age: today / this week / older
- Scrollbar indicators show where marks are
- Marks follow edits automatically

### Pin & Call Chain

| Shortcut | Action |
|----------|--------|
| `Alt+Shift+D` | Pin current identifier or selected text |

- Pin key functions and navigate back with a click
- Right-click a pin → **Add Called Function** to build a call chain tree
- Pins show in a hierarchical tree under the current session

### Sessions

Sessions group marks and pins for different reading tasks (e.g. "Auth Module", "Payment Flow").

- **New Session**: `+` button in sidebar title, or command palette
- **Switch Session**: click a session name in the sidebar, or click the status bar
- **Rename / Delete**: right-click a session in the sidebar
- All data persists across restarts

### Other

- **Toggle Marks Visibility**: command palette — temporarily hide all marks
- **Clear All Marks in File**: command palette — remove all marks in current file
- **Coverage**: bottom status bar shows `Session Name | 34%` for current file
