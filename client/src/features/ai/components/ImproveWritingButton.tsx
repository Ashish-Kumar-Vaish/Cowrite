import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { useEditorState, type Editor } from "@tiptap/react";
import { aiService } from "../ai.service";
import { getImproveBlockReason } from "../improveGuard";
import { Button } from "../../../components/ui/Button";
import { useToast } from "../../../hooks/useToast";
import { getErrorMessage } from "../../../utils/getErrorMessage";
import { cn } from "../../../utils/cn";
import type { Transaction } from "@tiptap/pm/state";
import { useAuth } from "../../auth";
import { GeminiKeyModal } from "./GeminiKeyModal";

const GeminiIcon = ({ size = 15 }: { size?: number | string }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className="shrink-0"
  >
    <path
      d="M12 0C12 6.627 17.373 12 24 12C17.373 12 12 17.373 12 24C12 17.373 6.627 12 0 12C6.627 12 12 6.627 12 0Z"
      fill="currentColor"
    />
  </svg>
);

type InlineNode = { type: "text"; text: string } | { type: "hardBreak" };

function textToInlineNodes(text: string): InlineNode[] {
  const parts = text.split(/\r?\n/);
  const nodes: InlineNode[] = [];

  parts.forEach((part, index) => {
    if (index > 0) {
      nodes.push({ type: "hardBreak" });
    }

    if (part.length > 0) {
      nodes.push({ type: "text", text: part });
    }
  });

  return nodes;
}

function textToParagraphNodes(text: string) {
  const blocks = text.trim().split(/\r?\n{2,}/);

  return blocks.map((block) => {
    const content = textToInlineNodes(block);

    return content.length > 0
      ? { type: "paragraph" as const, content }
      : { type: "paragraph" as const };
  });
}

export function ImproveWritingButton({ editor }: { editor: Editor | null }) {
  const { user } = useAuth();
  const toast = useToast();
  const selection = useEditorState({
    editor,
    selector: ({ editor }) => {
      const empty = !editor || editor.state.selection.empty;
      return {
        empty,
        blockReason: empty ? null : getImproveBlockReason(editor.state),
      };
    },
  });
  const empty = selection?.empty ?? true;
  const blockReason = selection?.blockReason ?? null;

  const [loading, setLoading] = useState(false);
  const [showKeyModal, setShowKeyModal] = useState(false);

  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const handleImprove = async () => {
    if (!editor || editor.isDestroyed) {
      return;
    }

    const { from, to, $from, $to } = editor.state.selection;
    const isMultiBlock = !($from.sameParent($to) && $from.parent.isTextblock);

    const reason = getImproveBlockReason(editor.state);
    if (reason) {
      toast(reason, "error");
      return;
    }

    const selectedText = editor.state.doc.textBetween(from, to, "\n\n", "\n");

    if (!selectedText.trim()) {
      return;
    }

    const wasEditable = editor.isEditable;
    setLoading(true);
    // Setting the editor to read-only to prevent user from making changes
    // while AI service is processing, to avoid conflicts
    editor.setEditable(false);

    const pos = { from, to, insertPos: from };
    let hasDeletedOriginal = false;
    let bufferedText = "";
    let stale = false;

    // Collaborators can edit the selection while the request is running
    const selectionChanged = () =>
      editor.state.doc.textBetween(pos.from, pos.to, "\n\n", "\n") !==
        selectedText ||
      getImproveBlockReason(editor.state, pos.from, pos.to) !== null;

    const handleTransaction = ({
      transaction,
    }: {
      transaction: Transaction;
    }) => {
      if (!transaction.docChanged || editor.isDestroyed) {
        return;
      }

      pos.from = transaction.mapping.map(pos.from, -1);
      pos.to = transaction.mapping.map(pos.to, 1);
      // assoc=1 advances insertPos past text inserted right at insertPos
      // without double-counting chunk.length manually.
      pos.insertPos = transaction.mapping.map(pos.insertPos, 1);
    };

    editor.on("transaction", handleTransaction);

    const controller = new AbortController();
    abortRef.current = controller;

    const cleanup = () => {
      editor.off("transaction", handleTransaction);

      // Restore the prior editability instead of blindly forcing true
      if (!editor.isDestroyed) {
        editor.setEditable(wasEditable);
      }

      abortRef.current = null;
    };

    try {
      await aiService.improveWriting(
        selectedText,
        (chunk) => {
          if (controller.signal.aborted || editor.isDestroyed) {
            return;
          }

          if (isMultiBlock) {
            bufferedText += chunk;
            return;
          }

          if (stale || (!hasDeletedOriginal && selectionChanged())) {
            stale = true;
            return;
          }

          if (!hasDeletedOriginal) {
            editor
              .chain()
              .focus()
              .deleteRange({ from: pos.from, to: pos.to })
              .run();

            hasDeletedOriginal = true;
          }

          const nodes = textToInlineNodes(chunk);

          if (nodes.length > 0) {
            editor.chain().insertContentAt(pos.insertPos, nodes).run();
          }
        },
        () => {
          if (!controller.signal.aborted && !editor.isDestroyed) {
            if (stale || (isMultiBlock && selectionChanged())) {
              toast(
                "Selection changed while improving, nothing applied",
                "error",
              );
            } else if (isMultiBlock) {
              if (bufferedText.trim().length > 0) {
                const paragraphs = textToParagraphNodes(bufferedText);

                editor
                  .chain()
                  .focus()
                  .deleteRange({ from: pos.from, to: pos.to })
                  .insertContentAt(pos.from, paragraphs)
                  .run();

                toast("Improved writing successfully", "success");
              } else {
                toast("AI returned an empty response", "error");
              }
            } else {
              toast("Improved writing successfully", "success");
            }
          }

          cleanup();
          setLoading(false);
        },
        (err) => {
          if (!controller.signal.aborted) {
            toast(getErrorMessage(err, "Failed to improve writing"), "error");

            // On error restore the original inline text if it was already deleted
            if (!isMultiBlock && hasDeletedOriginal && !editor.isDestroyed) {
              editor
                .chain()
                .focus()
                .deleteRange({ from: pos.from, to: pos.insertPos })
                .insertContentAt(pos.from, textToInlineNodes(selectedText))
                .run();
            }
          }

          cleanup();
          setLoading(false);
        },
        controller.signal,
      );
    } catch (err) {
      cleanup();
      setLoading(false);

      if (!controller.signal.aborted) {
        toast(getErrorMessage(err, "Failed to improve writing"), "error");
      }
    }
  };

  const handleClick = () => {
    if (!user) {
      toast("Sign in to use AI features", "error");
      return;
    }

    if (!user.geminiKeyHint) {
      setShowKeyModal(true);
      return;
    }

    handleImprove();
  };

  return (
    <>
      <Button
        className={cn(
          "btn-violet",
          loading || empty || blockReason ? "cursor-not-allowed" : "",
        )}
        onClick={handleClick}
        disabled={loading || empty || !!blockReason}
        title={blockReason ?? "Improve selected text with AI"}
      >
        {loading ? (
          <>
            <Loader2 size={15} className="animate-spin" />
            Improving...
          </>
        ) : (
          <>
            <GeminiIcon size={15} />
            Improve
          </>
        )}
      </Button>

      {showKeyModal && (
        <GeminiKeyModal
          onClose={() => setShowKeyModal(false)}
          onSaved={() => {
            setShowKeyModal(false);
            handleImprove();
          }}
        />
      )}
    </>
  );
}
