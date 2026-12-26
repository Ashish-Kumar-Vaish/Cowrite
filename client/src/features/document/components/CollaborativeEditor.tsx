import { useEffect, useRef } from "react";
import { BubbleMenu } from "@tiptap/react/menus";
import { MessageSquare } from "lucide-react";
import type { HocuspocusProvider } from "@hocuspocus/provider";
import {
  Editor,
  EditorToolbar,
  useCollaboration,
  useDocumentEditor,
} from "../../editor";
import { CommentHoverCard, type Comment } from "../../comment";
import type { Editor as TiptapEditor } from "@tiptap/core";
import type { Document } from "../document.types";
import { BrutalButton } from "../../../components/ui/BrutalButton";
import type * as Y from "yjs";

export interface AwarenessUser {
  id: string;
  name: string;
  avatar?: string | null;
  isAnonymous: boolean;
  color: string;
}

interface CollaborativeEditorProps {
  document: Document;
  canSave: boolean;
  canComment: boolean;
  isAnonymous: boolean;
  zoom: number;
  comments: Comment[];
  onZoomIn: () => void;
  onZoomOut: () => void;
  onZoomReset: () => void;
  onProviderReady: (
    ydoc: Y.Doc | null,
    provider: HocuspocusProvider | null,
  ) => void;
  onConnectedChange: (connected: boolean) => void;
  onHasConnectedChange: (hasConnected: boolean) => void;
  onSyncedChange: (synced: boolean) => void;
  onUnsyncedChangesChange: (count: number) => void;
  onEditorReady: (editor: TiptapEditor | null) => void;
  onAwarenessUsers: (users: AwarenessUser[]) => void;
  onOpenComments: () => void;
}

export function CollaborativeEditor({
  document,
  canSave,
  canComment,
  isAnonymous,
  zoom,
  comments,
  onZoomIn,
  onZoomOut,
  onZoomReset,
  onProviderReady,
  onConnectedChange,
  onHasConnectedChange,
  onSyncedChange,
  onUnsyncedChangesChange,
  onEditorReady,
  onAwarenessUsers,
  onOpenComments,
}: CollaborativeEditorProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  const wsEnabled =
    canSave || (document.collaborators?.length ?? 0) > 0 || !!document.isPublic;

  const { ydoc, provider, connected, hasConnected, synced, unsyncedChanges } =
    useCollaboration({
      documentId: document.id,
      enabled: wsEnabled,
    });

  useEffect(() => {
    if (!provider?.awareness) {
      onAwarenessUsers([]);
      return;
    }

    const updateUsers = () => {
      const states = provider.awareness!.getStates();
      const uniqueUsers = new Map<string, AwarenessUser>();

      states.forEach((state) => {
        if (state.user?.id) {
          uniqueUsers.set(state.user.id, state.user);
        }
      });

      onAwarenessUsers(Array.from(uniqueUsers.values()));
    };

    provider.awareness.on("change", updateUsers);
    updateUsers();

    return () => {
      provider.awareness?.off("change", updateUsers);
    };
  }, [provider, onAwarenessUsers]);

  const editor = useDocumentEditor({
    ydoc,
    provider,
    editable: canSave,
    collaborative: true,
    showCursors: !isAnonymous,
  });

  useEffect(() => {
    onConnectedChange(connected);
  }, [connected, onConnectedChange]);

  useEffect(() => {
    onHasConnectedChange(hasConnected);
  }, [hasConnected, onHasConnectedChange]);

  useEffect(() => {
    onSyncedChange(synced);
  }, [synced, onSyncedChange]);

  useEffect(() => {
    onUnsyncedChangesChange(unsyncedChanges);
  }, [unsyncedChanges, onUnsyncedChangesChange]);

  useEffect(() => {
    onEditorReady(editor);
  }, [editor, onEditorReady]);

  useEffect(() => {
    onProviderReady(ydoc, provider);
  }, [ydoc, provider, onProviderReady]);

  return (
    <>
      {canSave && (
        <EditorToolbar
          editor={editor}
          zoom={zoom}
          onZoomIn={onZoomIn}
          onZoomOut={onZoomOut}
          onZoomReset={onZoomReset}
        />
      )}

      {canComment && editor && (
        <BubbleMenu
          editor={editor}
          options={{
            offset: 6,
            placement: "top",
            flip: true,
            shift: { padding: 8 },
          }}
          shouldShow={({ state }) => !state.selection.empty}
        >
          <BrutalButton
            className="bg-yellow-300 text-black text-xs"
            onClick={onOpenComments}
          >
            <MessageSquare size={14} />
            Comment
          </BrutalButton>
        </BubbleMenu>
      )}

      <div
        id="editor-container"
        ref={containerRef}
        className="prose max-w-none"
      >
        <Editor editor={editor} zoom={zoom} />
      </div>

      <CommentHoverCard comments={comments} containerRef={containerRef} />
    </>
  );
}
