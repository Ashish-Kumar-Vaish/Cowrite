import type { EditorState } from "@tiptap/pm/state";

// Improve works on plain text, so refuse selections it would damage.
// Returns the reason, or null when it is safe.
export function getImproveBlockReason(
  state: EditorState,
  from = state.selection.from,
  to = state.selection.to,
): string | null {
  const { doc } = state;
  const $from = doc.resolve(from);
  const $to = doc.resolve(to);
  const singleBlock = $from.sameParent($to) && $from.parent.isTextblock;
  let reason: string | null = null;

  if (singleBlock && $from.parent.type.spec.code) {
    return "Improve is not available for code blocks";
  }

  doc.nodesBetween(from, to, (node, _pos, parent) => {
    if (node.marks.length > 0) {
      reason = "Improve would remove formatting, links or comments here";
    } else if (
      !singleBlock &&
      parent === doc &&
      node.type.name !== "paragraph"
    ) {
      reason = "Across blocks, Improve only works on plain paragraphs";
    } else if (
      node.isInline &&
      !node.isText &&
      node.type.name !== "hardBreak"
    ) {
      reason = "Improve would remove content in this selection";
    }
  });

  return reason;
}
