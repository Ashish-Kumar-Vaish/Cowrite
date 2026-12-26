import { useCallback, useEffect, useRef, useState } from "react";
import { documentService } from "../document.service";
import type { Document } from "../document.types";
import { getErrorMessage } from "../../../utils/getErrorMessage";

export function useDocument(id: string, enabled = true) {
  const [document, setDocument] = useState<Document | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [errorStatus, setErrorStatus] = useState<number | null>(null);
  const isInitialLoad = useRef(true);

  const fetchDocument = useCallback(async () => {
    if (!id || !enabled) {
      return;
    }

    if (isInitialLoad.current) {
      setLoading(true);
    }

    setError(null);
    setErrorStatus(null);

    try {
      const data = await documentService.getDocument(id);

      setDocument(data);
    } catch (err) {
      setError(getErrorMessage(err, "Failed to load document"));
      const status = (err as Error & { status?: number })?.status;
      setErrorStatus(typeof status === "number" ? status : null);
    } finally {
      setLoading(false);
      isInitialLoad.current = false;
    }
  }, [id, enabled]);

  useEffect(() => {
    if (!enabled) {
      return;
    }

    isInitialLoad.current = true;
    fetchDocument();
  }, [fetchDocument, enabled]);

  return {
    document,
    loading,
    error,
    errorStatus,
    setDocument,
    refetch: fetchDocument,
  };
}
