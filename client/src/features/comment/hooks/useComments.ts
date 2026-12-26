import { useCallback, useEffect, useRef, useState } from "react";
import { commentService } from "../comment.service";
import type { Comment } from "../comment.types";
import { getErrorMessage } from "../../../utils/getErrorMessage";

export function useComments(documentId: string, enabled = true) {
  const [comments, setComments] = useState<Comment[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isInitialLoad = useRef(true);
  const latestRequestId = useRef(0);

  const fetchComments = useCallback(async () => {
    if (!documentId || !enabled) {
      setComments([]);
      setLoading(false);
      isInitialLoad.current = true;

      return;
    }

    const requestId = ++latestRequestId.current;

    if (isInitialLoad.current) {
      setLoading(true);
    }

    setError(null);

    try {
      const data = await commentService.getComments(documentId);

      if (requestId === latestRequestId.current) {
        setComments(data);
      }
    } catch (err) {
      if (requestId === latestRequestId.current) {
        setError(getErrorMessage(err, "Failed to fetch comments"));
      }
    } finally {
      if (requestId === latestRequestId.current) {
        setLoading(false);
        isInitialLoad.current = false;
      }
    }
  }, [documentId, enabled]);

  useEffect(() => {
    isInitialLoad.current = true;
    fetchComments();
  }, [fetchComments]);

  return { comments, loading, error, setComments, refetch: fetchComments };
}
