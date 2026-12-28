import { Link } from "react-router-dom";
import { FOOTER_LINKS } from "../config/nav";
import { useAuth } from "../features/auth";

const AUTHENTICATED_FOOTER_LINKS = [
  { label: "About", to: "/about" },
  { label: "Dashboard", to: "/dashboard" },
  { label: "Documents", to: "/documents" },
  { label: "Settings", to: "/settings" },
];

export function Footer() {
  const { user, loading } = useAuth();
  const links = loading
    ? [{ label: "About", to: "/about" }]
    : user
      ? AUTHENTICATED_FOOTER_LINKS
      : FOOTER_LINKS;

  return (
    <footer className="bg-black px-6 py-8 border-t-4 border-black overflow-x-hidden">
      <div
        className="max-w-6xl mx-auto flex flex-col sm:flex-row items-start justify-between 
        flex-wrap gap-10 sm:gap-4"
      >
        <div className="font-black text-md text-white/50 uppercase tracking-widest min-w-0">
          <Link to="/" className="inline-block max-w-full">
            <img
              src="/cowrite_wordmark.png"
              alt="Cowrite Wordmark"
              className="h-10 sm:h-12 w-auto max-w-full mb-4 dark:invert select-none"
              draggable={false}
            />
          </Link>
          <p>Built with obsession.</p>
        </div>

        <div className="flex flex-col sm:flex-row flex-wrap gap-4 sm:gap-6">
          {links.map((link) => (
            <Link
              key={link.to}
              to={link.to}
              className="text-white/40 hover:text-pink-300 text-sm font-black uppercase 
              tracking-widest transition-colors"
            >
              {link.label}
            </Link>
          ))}
        </div>
      </div>
    </footer>
  );
}
