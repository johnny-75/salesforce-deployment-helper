import { Link } from "@tanstack/react-router";
import { ShieldCheck } from "lucide-react";
import { SessionMenu } from "@/components/auth/session-menu";

export function AppHeader() {
  return (
    <header className="border-b">
      <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-3 px-4 py-4 sm:px-8">
        <Link to="/" className="flex min-w-0 items-center gap-2 font-bold text-foreground">
          <ShieldCheck size={24} aria-hidden="true" className="shrink-0 text-primary" />
          <span className="truncate">Deployment Helper</span>
        </Link>
        <nav aria-label="Main" className="ml-auto flex shrink-0 items-center gap-1 text-sm">
          <Link
            to="/users"
            className="rounded-md px-3 py-2 text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            Users
          </Link>
          <Link
            to="/releases"
            className="rounded-md px-3 py-2 text-muted-foreground hover:bg-accent hover:text-foreground"
            activeProps={{
              className: "rounded-md px-3 py-2 font-medium text-foreground bg-accent",
            }}
          >
            Releases
          </Link>
          <Link
            to="/security"
            className="rounded-md px-3 py-2 text-muted-foreground hover:bg-accent hover:text-foreground"
            activeProps={{
              className: "rounded-md px-3 py-2 font-medium text-foreground bg-accent",
            }}
          >
            Security
          </Link>
          <Link
            to="/audit"
            className="rounded-md px-3 py-2 text-muted-foreground hover:bg-accent hover:text-foreground"
            activeProps={{
              className: "rounded-md px-3 py-2 font-medium text-foreground bg-accent",
            }}
          >
            Audit log
          </Link>
        </nav>
        <SessionMenu />
      </div>
    </header>
  );
}
