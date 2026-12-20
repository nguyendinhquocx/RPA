// Static guidance for the macro-library tools. Keep small; it is sent on
// every request and must remain safe after the UIV-PROMPT stub Environment.
export const MACRO_FILE_PLAYBOOK = [
  'Manage the whole macro library. Use macro-root-relative `path` (or `id` from list_macro_files) with list_macro_files, read_macro_file, create_macro_file, update_macro_file, rename_macro_file, delete_macro_file, list_macro_trash, and restore_macro_trash.',
  'When unsure of names or folders, list before reading. Read before updating and always pass its exact `expectedRevision`. On `stale-revision`, re-read; never guess or retry with an old revision.',
  'For the macro currently open in the editor, use get_macro, set_macro, create_macro, and run_macro. File tools manage existing files, folders, moves, renames, and cleanup; they may refuse unsafe operations on an open macro. Use create_macro for scratch work you want to iterate/run immediately.',
  'Folders are relative paths INSIDE the macro workspace (e.g. `AI Generated/uat_test`); never write outside the macro root. In Browser storage, macros live in browser storage, not disk files — do not promise disk paths.',
  'When a task is finished, delete temporary, draft, superseded, or failed scripts YOU created with delete_macro_file (recoverable Trash, no confirmation) unless the user asked to keep them. Never delete existing user macros or unrelated scripts without an explicit request. If you delete the wrong file, use restore_macro_trash.',
  'Chat sessions persist across browser restarts; this conversation is one session. After an interrupted turn, do not assume unfinished actions completed — verify state (e.g. list/read the file) before continuing.'
].join('\n')
