import { useEffect, useState } from "react";
import * as Y from "yjs";
import { HocuspocusProvider } from "@hocuspocus/provider";
import { storage } from "../../../lib/storage";
import { useAuth } from "../../auth";
import { generateColor } from "../../../utils/generateColor";
import { logger } from "../../../lib/logger";
import { refreshAccessToken } from "../../../lib/authSession";

interface UseCollaborationOptions {
  documentId: string;
  enabled: boolean;
}

const ANIMALS = [
  "Penguin",
  "Panda",
  "Koala",
  "Fox",
  "Raccoon",
  "Hedgehog",
  "Otter",
  "Capybara",
  "Axolotl",
  "Quokka",
];

const getAnonName = (sessionId: string) => {
  const index = sessionId.charCodeAt(0) % ANIMALS.length;
  return `Anonymous ${ANIMALS[index]}`;
};

const getAnonSessionId = () => {
  const key = "anon_session_id";
  let id = localStorage.getItem(key);
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem(key, id);
  }
  return id;
};

function getTokenExpiryMs(token: string): number | null {
  try {
    const payloadSegment = token.split(".")[1];
    const json = atob(payloadSegment.replace(/-/g, "+").replace(/_/g, "/"));
    const payload = JSON.parse(json) as { exp?: number };
    return typeof payload.exp === "number" ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

function isTokenUsable(token: string): boolean {
  const expiresAt = getTokenExpiryMs(token);
  return expiresAt !== null && expiresAt - Date.now() > 5000;
}

function getRefreshDelayMs(token: string): number | null {
  const expiresAt = getTokenExpiryMs(token);

  if (expiresAt === null) {
    return null;
  }

  const remaining = expiresAt - Date.now();
  const lead = Math.min(60_000, remaining * 0.25);

  return Math.max(0, remaining - lead);
}

function isRetryableAuthFailure(reason: string): boolean {
  const normalized = reason.toLowerCase();
  return (
    normalized.includes("expired") ||
    normalized.includes("unauthorized") ||
    normalized.includes("invalid token")
  );
}

export function useCollaboration({
  documentId,
  enabled = true,
}: UseCollaborationOptions) {
  const { user } = useAuth();
  const [ydoc, setYdoc] = useState<Y.Doc | null>(null);
  const [provider, setProvider] = useState<HocuspocusProvider | null>(null);
  const [connected, setConnected] = useState(false);
  const [hasConnected, setHasConnected] = useState(false);
  const [synced, setSynced] = useState(false);
  const [unsyncedChanges, setUnsyncedChanges] = useState(0);

  // Create and destroy Y.Doc + provider inside the same effect so
  // document/key changes never leak or reuse destroyed docs.
  useEffect(() => {
    if (!enabled) {
      setYdoc(null);
      setProvider(null);
      setConnected(false);
      setHasConnected(false);
      setSynced(false);
      setUnsyncedChanges(0);

      return;
    }

    const doc = new Y.Doc();
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;
    let isOpen = false;

    const scheduleTokenRefresh = (minDelayMs = 0) => {
      clearTimeout(refreshTimer);

      const token = storage.getToken();
      const delay = token ? getRefreshDelayMs(token) : null;

      if (delay === null || cancelled) {
        return;
      }

      refreshTimer = setTimeout(
        async () => {
          const refreshed = await refreshAccessToken();

          if (cancelled) {
            return;
          }

          if (!refreshed) {
            scheduleTokenRefresh(5000);

            return;
          }

          if (isOpen) {
            try {
              await hocuspocusProvider.sendToken();
            } catch (error) {
              logger.error(
                { error, documentId },
                "Failed to send refreshed token",
              );
            }
          }

          scheduleTokenRefresh();
        },
        Math.max(minDelayMs, delay),
      );
    };

    const hocuspocusProvider = new HocuspocusProvider({
      url: import.meta.env.VITE_WS_URL,
      name: documentId,
      token: async () => {
        const current = storage.getToken();

        if (current && isTokenUsable(current)) {
          return current;
        }

        const refreshed = await refreshAccessToken();

        return refreshed ?? "";
      },
      document: doc,
      onConnect() {
        setConnected(true);
        setHasConnected(true);
      },
      onAuthenticated() {
        isOpen = true;
        scheduleTokenRefresh();
      },
      onDisconnect() {
        isOpen = false;
        clearTimeout(refreshTimer);
        setConnected(false);
        setSynced(false);
      },
      onAuthenticationFailed({ reason }) {
        logger.error({ reason, documentId }, "Hocuspocus auth failed");

        if (isRetryableAuthFailure(reason)) {
          void refreshAccessToken();
        }
      },
      onSynced() {
        setSynced(true);
      },
      onUnsyncedChanges({ number }) {
        setUnsyncedChanges(number);
      },
    });

    setYdoc(doc);
    setProvider(hocuspocusProvider);

    return () => {
      cancelled = true;
      clearTimeout(refreshTimer);
      hocuspocusProvider.destroy();
      doc.destroy();
      setYdoc(null);
      setProvider(null);
      setConnected(false);
      setHasConnected(false);
      setSynced(false);
      setUnsyncedChanges(0);
    };
  }, [documentId, enabled]);

  // Update awareness field when user changes
  useEffect(() => {
    if (provider && synced) {
      const anonId = getAnonSessionId();

      provider.setAwarenessField("user", {
        id: user?.id ?? anonId,
        name: user?.name ?? getAnonName(anonId),
        avatar: user?.avatar ?? null,
        isAnonymous: !user,
        color: user?.id
          ? generateColor(user.id).hex
          : generateColor(anonId).hex,
      });
    }
  }, [provider, synced, user]);

  return {
    provider,
    ydoc,
    connected,
    hasConnected,
    synced,
    unsyncedChanges,
  };
}
