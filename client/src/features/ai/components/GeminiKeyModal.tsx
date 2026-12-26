import { useState } from "react";
import { X, Wand2 } from "lucide-react";
import { useAuth } from "../../auth";
import { userService } from "../../user/user.service";
import { Button } from "../../../components/ui/Button";
import { ErrorMessage } from "../../../components/ui/ErrorMessage";
import { PasswordInput } from "../../../components/ui/PasswordInput";
import { Spinner } from "../../../components/ui/Spinner";
import { getErrorMessage } from "../../../utils/getErrorMessage";
import { useToast } from "../../../hooks/useToast";

interface GeminiKeyModalProps {
  onClose: () => void;
  onSaved: () => void;
}

export function GeminiKeyModal({ onClose, onSaved }: GeminiKeyModalProps) {
  const { updateUser } = useAuth();
  const toast = useToast();
  const [apiKey, setApiKey] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const handleSave = async () => {
    const key = apiKey.trim();

    if (!key) {
      setError("Required");
      return;
    }

    setLoading(true);
    setError("");

    try {
      const updated = await userService.updateGeminiApiKey(key);

      updateUser(updated);
      toast("API key saved", "success");
      onSaved();
    } catch (err) {
      setError(getErrorMessage(err, "Failed to save API key"));
      setLoading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40"
      onClick={!loading ? onClose : undefined}
    >
      <div
        className="card w-full max-w-md flex flex-col gap-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 font-bold text-lg">
            <Wand2 size={22} />
            Add your Gemini API key
          </div>

          <Button
            className="btn-secondary"
            onClick={onClose}
            disabled={loading}
          >
            <X size={16} />
          </Button>
        </div>

        <p className="text-sm font-medium">
          AI features run on your own Gemini API key and quota. Cowrite doesn't
          provide one. Get a free key at{" "}
          <a
            href="https://aistudio.google.com/"
            target="_blank"
            rel="noreferrer"
            className="font-black text-blue-500 underline"
          >
            aistudio.google.com
          </a>
          .
        </p>

        <div
          className="flex flex-col gap-1"
          onKeyDown={(e) => {
            if (e.key === "Enter" && !loading) {
              handleSave();
            }
          }}
        >
          <label className="font-bold text-sm">API Key</label>

          <PasswordInput
            placeholder="Paste your API key..."
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            disabled={loading}
            autoComplete="off"
            autoFocus
          />
        </div>

        {error && <ErrorMessage message={error} />}

        <div className="flex justify-end gap-2">
          <Button
            className="btn-secondary"
            onClick={onClose}
            disabled={loading}
          >
            Cancel
          </Button>

          <Button
            className="btn-primary"
            onClick={handleSave}
            disabled={loading || !apiKey.trim()}
          >
            {loading && <Spinner />}
            Save & Improve
          </Button>
        </div>
      </div>
    </div>
  );
}
