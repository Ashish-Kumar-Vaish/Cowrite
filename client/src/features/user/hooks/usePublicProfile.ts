import { useEffect, useState } from "react";
import { userService } from "../user.service";
import type { PublicUser } from "../../../types/user";
import { getErrorMessage } from "../../../utils/getErrorMessage";

export function usePublicProfile(username: string) {
  const [user, setUser] = useState<PublicUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!username) {
      return;
    }

    let cancelled = false;

    const fetchPublicProfile = async () => {
      setLoading(true);
      setError(null);

      try {
        const data = await userService.getPublicProfile(username);

        if (!cancelled) {
          setUser(data);
        }
      } catch (err) {
        if (!cancelled) {
          setError(getErrorMessage(err, "Failed to fetch public profile"));
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };

    void fetchPublicProfile();

    return () => {
      cancelled = true;
    };
  }, [username]);

  return { user, loading, error };
}
