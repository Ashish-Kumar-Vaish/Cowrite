import { useNavigate, useParams } from "react-router-dom";
import { useCallback, useEffect, useRef, useState } from "react";
import type * as Y from "yjs";
import type { HocuspocusProvider } from "@hocuspocus/provider";
import { useDocument } from "../hooks/useDocument";
import { Loading } from "../../../components/ui/Loading";
import { documentService } from "../document.service";
import { DocumentSettingsModal } from "../components/settings/DocumentSettingsModal";
import { ErrorPage } from "../../../components/ErrorPage";
import { useAuth } from "../../auth";
import { DocumentHeader } from "../components/DocumentHeader";
import { useDebouncedCallback } from "../../../hooks/useDebouncedCallback";
import { Button } from "../../../components/ui/Button";
import { VersionsSidebar } from "../../version";
import { CommentsSidebar, useComments } from "../../comment";
import {
  CollaborativeEditor,
  type AwarenessUser,
} from "../components/CollaborativeEditor";
import type { Editor as TiptapEditor } from "@tiptap/core";
import {
  clearPendingCommentRange,
  setPendingCommentRange,
} from "../../editor/extensions/PendingCommentHighlight";
import { useDocumentMeta } from "../../editor";
import { logger } from "../../../lib/logger";
import { useToast } from "../../../hooks/useToast";

export function DocumentPage() {
  const navigate = useNavigate();
  const toast = useToast();
  const [zoom, setZoom] = useState(100);
  const [showSettings, setShowSettings] = useState(false);
  const [showVersions, setShowVersions] = useState(false);
  const [showComments, setShowComments] = useState(false);
  const [editorKey, setEditorKey] = useState(0);
  const [connected, setConnected] = useState(false);
  const [hasConnected, setHasConnected] = useState(false);
  const [synced, setSynced] = useState(false);
  const [unsyncedChanges, setUnsyncedChanges] = useState(0);
  const [editor, setEditor] = useState<TiptapEditor | null>(null);
  const [awarenessUsers, setAwarenessUsers] = useState<AwarenessUser[]>([]);
  const [ydoc, setYdoc] = useState<Y.Doc | null>(null);
  const providerRef = useRef<HocuspocusProvider | null>(null);

  const { id } = useParams<{ id: string }>();
  const { user, loading: authLoading } = useAuth();
  const { document, loading, error, errorStatus, setDocument, refetch } =
    useDocument(id ?? "", !authLoading);

  const {
    comments,
    setComments,
    loading: commentsLoading,
    error: commentsError,
    refetch: refetchComments,
  } = useComments(id ?? "", !authLoading && !!user);

  // Move 403 redirect out of render phase
  useEffect(() => {
    if (!authLoading && error && errorStatus === 403 && id) {
      navigate(`/document/${id}/request-access`, { replace: true });
    }
  }, [authLoading, error, errorStatus, id, navigate]);

  const isCollaborator =
    document?.collaborators?.some((c) => c.user.id === user?.id) ?? false;

  const collaboratorRole = document?.collaborators?.find(
    (c) => c.user.id === user?.id,
  )?.role;

  const isAnonymous = !user;
  const isOwner = document?.ownerId === user?.id;
  const isEditor = isCollaborator && collaboratorRole === "EDITOR";
  const isViewer = isCollaborator && collaboratorRole === "VIEWER";
  const canSave = !!(isOwner || isEditor);
  const canComment = !!(isOwner || isEditor || isViewer);

  const handleProviderReady = useCallback(
    (nextYdoc: Y.Doc | null, nextProvider: HocuspocusProvider | null) => {
      setYdoc(nextYdoc);
      providerRef.current = nextProvider;
    },
    [],
  );

  // Immediately re-sync the live WebSocket's server-side readOnly flag AND
  // refresh REST document state whenever collaborators or visibility change.
  const handlePermissionsChanged = useCallback(() => {
    void refetch();

    if (providerRef.current) {
      providerRef.current.sendToken().catch((err) => {
        logger.error(
          { err, id },
          "Failed to resync WS token after permission change",
        );
      });
    }
  }, [refetch, id]);

  const handleCommentsChanged = useCallback(() => {
    if (user) {
      void refetchComments();
    }
  }, [refetchComments, user]);

  const { title: liveTitle, setTitle: setLiveTitle } = useDocumentMeta(
    ydoc,
    synced,
    handlePermissionsChanged,
    handleCommentsChanged,
  );

  useEffect(() => {
    if (synced && liveTitle === null && document?.title) {
      setLiveTitle(document.title, true);
    }
  }, [synced, liveTitle, document?.title, setLiveTitle]);

  const displayTitle = liveTitle ?? document?.title ?? "";

  const debouncedSaveTitle = useDebouncedCallback(
    async (docId: string, newTitle: string) => {
      const titleToSave = newTitle.trim() || "Untitled";

      try {
        await documentService.updateDocumentTitle(docId, {
          title: titleToSave,
        });
      } catch (err) {
        logger.error({ err, id: docId }, "Failed to save document title");
        toast("Failed to save document title", "error");
      }
    },
    2000,
  );

  const handleTitleChange = (newTitle: string) => {
    if (!document || !canSave || !id) {
      return;
    }

    setLiveTitle(newTitle);
    debouncedSaveTitle(id, newTitle);
  };

  const handleOpenComments = () => {
    if (editor && !editor.isDestroyed && !editor.state.selection.empty) {
      const { from, to } = editor.state.selection;
      setPendingCommentRange(editor, from, to);
    }

    setShowComments(true);
  };

  const handleCloseComments = () => {
    if (editor && !editor.isDestroyed) {
      clearPendingCommentRange(editor);
    }

    setShowComments(false);
  };

  if (!id) {
    return <ErrorPage message="Invalid document id" />;
  }

  if (authLoading || loading) {
    return <Loading />;
  }

  if (error) {
    if (errorStatus === 403) {
      return null;
    }

    return <ErrorPage message={error} />;
  }

  if (!document) {
    return <ErrorPage message="Document not found" />;
  }

  return (
    <div>
      <DocumentHeader
        document={{ ...document, title: displayTitle }}
        connected={connected}
        hasConnected={hasConnected}
        synced={synced}
        unsyncedChanges={unsyncedChanges}
        canSave={canSave}
        isOwner={isOwner}
        isViewer={isViewer}
        isEditor={isEditor}
        onTitleChange={handleTitleChange}
        onSettingsOpen={() => setShowSettings(true)}
        onHistoryOpen={() => setShowVersions(true)}
        onCommentsOpen={handleOpenComments}
        awarenessUsers={awarenessUsers}
      />

      {!canSave && (
        <div
          className="flex items-center justify-between px-6 py-3 border-b-2 border-black 
          bg-white sticky top-[calc(var(--navbar-height)+var(--document-header-height))] z-10"
        >
          {user ? (
            <>
              <span className="text-sm font-black text-black/40">
                You don't have permission to edit this document
              </span>

              <Button
                className="btn-primary font-black text-sm"
                onClick={() => navigate(`/document/${id}/request-access`)}
              >
                Request Access
              </Button>
            </>
          ) : (
            <>
              <span className="text-sm font-black text-black/40">
                Sign in to edit this document
              </span>

              <Button
                className="btn-primary font-black text-sm"
                onClick={() => navigate("/login")}
              >
                Sign In
              </Button>
            </>
          )}
        </div>
      )}

      <CollaborativeEditor
        key={editorKey}
        document={document}
        canSave={canSave}
        canComment={canComment}
        isAnonymous={isAnonymous}
        zoom={zoom}
        comments={comments}
        onZoomIn={() => setZoom((z) => Math.min(200, z + 10))}
        onZoomOut={() => setZoom((z) => Math.max(50, z - 10))}
        onZoomReset={() => setZoom(100)}
        onProviderReady={handleProviderReady}
        onConnectedChange={setConnected}
        onHasConnectedChange={setHasConnected}
        onSyncedChange={setSynced}
        onUnsyncedChangesChange={setUnsyncedChanges}
        onEditorReady={setEditor}
        onAwarenessUsers={setAwarenessUsers}
        onOpenComments={handleOpenComments}
      />

      {showSettings && document && (
        <DocumentSettingsModal
          document={document}
          onClose={() => setShowSettings(false)}
          onUpdate={setDocument}
          onRefetch={refetch}
        />
      )}

      {showVersions && (
        <VersionsSidebar
          documentId={id}
          isOwner={isOwner}
          onClose={() => setShowVersions(false)}
          onRestore={() => {
            debouncedSaveTitle.cancel();
            setShowVersions(false);
            setEditorKey((k) => k + 1);
            void refetch();
          }}
        />
      )}

      {showComments && (
        <CommentsSidebar
          documentId={id}
          editor={editor}
          canComment={canComment}
          isOwner={isOwner}
          comments={comments}
          setComments={setComments}
          loading={commentsLoading}
          error={commentsError}
          refetch={refetchComments}
          onClose={handleCloseComments}
        />
      )}
    </div>
  );
}
