import { useCallback, useEffect, useRef, useState } from "react";
import * as Y from "yjs";

export function useDocumentMeta(
  ydoc: Y.Doc | null,
  synced: boolean,
  onPermissionsChanged: () => void,
  onCommentsChanged: () => void,
) {
  const map = ydoc?.getMap<string | number>("meta") ?? null;
  const [title, setTitleState] = useState<string | null>(null);
  const lastPermissionsVersion = useRef<number | null>(null);
  const lastCommentsVersion = useRef<number | null>(null);
  const baselineReady = useRef(false);

  const onPermissionsChangedRef = useRef(onPermissionsChanged);
  const onCommentsChangedRef = useRef(onCommentsChanged);

  useEffect(() => {
    onPermissionsChangedRef.current = onPermissionsChanged;
  }, [onPermissionsChanged]);

  useEffect(() => {
    onCommentsChangedRef.current = onCommentsChanged;
  }, [onCommentsChanged]);

  // Reset tracking when the Y.Doc instance changes
  useEffect(() => {
    setTitleState(null);
    lastPermissionsVersion.current = null;
    lastCommentsVersion.current = null;
    baselineReady.current = false;
  }, [map]);

  useEffect(() => {
    if (!map || !synced) {
      return;
    }

    const initialPermissions = map.get("permissionsVersion");
    lastPermissionsVersion.current =
      typeof initialPermissions === "number" ? initialPermissions : 0;

    const initialComments = map.get("commentsVersion");
    lastCommentsVersion.current =
      typeof initialComments === "number" ? initialComments : 0;

    baselineReady.current = true;
  }, [map, synced]);

  useEffect(() => {
    if (!map) {
      return;
    }

    const sync = () => {
      const currentTitle = map.get("title");

      if (typeof currentTitle === "string") {
        setTitleState(currentTitle);
      }

      if (!baselineReady.current) {
        return;
      }

      const permissionsVersion = map.get("permissionsVersion");

      if (
        typeof permissionsVersion === "number" &&
        permissionsVersion !== lastPermissionsVersion.current
      ) {
        lastPermissionsVersion.current = permissionsVersion;
        onPermissionsChangedRef.current();
      }

      const commentsVersion = map.get("commentsVersion");

      if (
        typeof commentsVersion === "number" &&
        commentsVersion !== lastCommentsVersion.current
      ) {
        lastCommentsVersion.current = commentsVersion;
        onCommentsChangedRef.current();
      }
    };

    sync();
    map.observe(sync);

    return () => {
      map.unobserve(sync);
    };
  }, [map]);

  const setTitle = useCallback(
    (newTitle: string, seedIfEmpty = false) => {
      if (!map) {
        return;
      }

      if (seedIfEmpty && map.get("title") !== undefined) {
        return;
      }

      map.set("title", newTitle);
    },
    [map],
  );

  return { title, setTitle };
}
