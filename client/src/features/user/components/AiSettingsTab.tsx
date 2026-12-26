import { useState } from "react";
import { useAuth } from "../../auth";
import { Wand2, Trash2 } from "lucide-react";
import { Section } from "../../../components/ui/Section";
import { getErrorMessage } from "../../../utils/getErrorMessage";
import { useToast } from "../../../hooks/useToast";
import { userService } from "../user.service";
import { Button } from "../../../components/ui/Button";
import { ConfirmModal } from "../../../components/ui/ConfirmModal";
import { PasswordInput } from "../../../components/ui/PasswordInput";

export function AiSettingsTab() {
  const { user, updateUser } = useAuth();
  const toast = useToast();
  const [apiKey, setApiKey] = useState("");
  const [loading, setLoading] = useState(false);
  const [showRemoveConfirm, setShowRemoveConfirm] = useState(false);

  const hasKey = !!user?.geminiKeyHint;

  const handleSave = async () => {
    if (!apiKey.trim()) {
      return;
    }

    setLoading(true);

    try {
      const updated = await userService.updateGeminiApiKey(apiKey.trim());

      updateUser(updated);
      setApiKey("");
      toast("API key saved", "success");
    } catch (err) {
      toast(getErrorMessage(err, "Failed to save API key"), "error");
    } finally {
      setLoading(false);
    }
  };

  const handleRemoveKey = async () => {
    setLoading(true);

    try {
      const updated = await userService.updateGeminiApiKey(null);

      updateUser(updated);
      toast("API key removed", "success");
    } catch (err) {
      toast(getErrorMessage(err, "Failed to remove API key"), "error");
    } finally {
      setLoading(false);
      setShowRemoveConfirm(false);
    }
  };

  return (
    <>
      <Section title="Gemini API Key">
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

        {hasKey ? (
          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="text-xs font-black uppercase tracking-widest mb-1">
                Current Key
              </p>

              <p className="text-sm font-medium font-mono tracking-widest">
                {user?.geminiKeyHint ?? "•".repeat(32)}
              </p>
            </div>

            <Button
              className="btn-red"
              onClick={() => setShowRemoveConfirm(true)}
              disabled={loading}
            >
              <Trash2 size={14} />
              Remove
            </Button>
          </div>
        ) : (
          <div className="flex gap-3">
            <PasswordInput
              placeholder="Enter your API key..."
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !loading) {
                  handleSave();
                }
              }}
              disabled={loading}
              autoComplete="off"
            />

            <Button
              className="btn-primary shrink-0"
              onClick={handleSave}
              disabled={loading || !apiKey.trim()}
            >
              <Wand2 size={14} />
              {loading ? "Saving..." : "Save API Key"}
            </Button>
          </div>
        )}
      </Section>

      <Section title="Status">
        <p className="text-sm font-medium">
          {hasKey
            ? "AI features are using your Gemini API key. Usage counts against your own Google quota."
            : "No API key set. AI features are disabled until you add one."}
        </p>
      </Section>

      {showRemoveConfirm && (
        <ConfirmModal
          title="Remove API Key?"
          message="AI features will stop working until you add a new key."
          confirmLabel="Remove"
          variant="warning"
          loading={loading}
          onConfirm={handleRemoveKey}
          onClose={() => setShowRemoveConfirm(false)}
        />
      )}
    </>
  );
}
