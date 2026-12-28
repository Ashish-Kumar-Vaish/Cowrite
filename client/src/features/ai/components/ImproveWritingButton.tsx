import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import type { Editor } from "@tiptap/react";
import { aiService } from "../ai.service";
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

function textToContentNodes(text: string) {
  const parts = text.split(/\r?\n/);
  const nodes: Array<{ type: "text"; text: string } | { type: "hardBreak" }> =
    [];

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

export function ImproveWritingButton({ editor }: { editor: Editor | null }) {
  const { user } = useAuth();
  const toast = useToast();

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

    const { from, to } = editor.state.selection;
    const selectedText = editor.state.doc.textBetween(from, to, "\n\n");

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

          if (!hasDeletedOriginal) {
            editor
              .chain()
              .focus()
              .deleteRange({ from: pos.from, to: pos.to })
              .run();

            hasDeletedOriginal = true;
          }

          const nodes = textToContentNodes(chunk);

          if (nodes.length > 0) {
            editor.chain().insertContentAt(pos.insertPos, nodes).run();
          }
        },
        () => {
          if (!controller.signal.aborted) {
            toast("Improved writing successfully", "success");
          }

          cleanup();
          setLoading(false);
        },
        (err) => {
          if (!controller.signal.aborted) {
            toast(getErrorMessage(err, "Failed to improve writing"), "error");

            // On error restore the original text if it was deleted
            if (hasDeletedOriginal && !editor.isDestroyed) {
              editor
                .chain()
                .focus()
                .deleteRange({ from: pos.from, to: pos.insertPos })
                .insertContentAt(pos.from, textToContentNodes(selectedText))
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
          loading || editor?.state.selection.empty ? "cursor-not-allowed" : "",
        )}
        onClick={handleClick}
        disabled={loading || editor?.state.selection.empty}
        title="Improve selected text with AI"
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
