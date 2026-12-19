import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "@tanstack/react-router";
import {
  Building2,
  Cloud,
  FolderKanban,
  GitBranch,
  KeyRound,
  LayoutDashboard,
  Rocket,
  ScrollText,
  ShieldCheck,
  UserCog,
  Users,
  type LucideIcon,
} from "lucide-react";
import { SessionMenu } from "@/components/auth/session-menu";
import { OperatorSessionMenu } from "@/components/operator/operator-session-menu";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";
import { operatorMeQuery } from "@/lib/operator-api";
import { meQuery } from "@/lib/password-reset-api";

/** `permission`: shown only to people whose `/me` permissions include it. */
type Item = { title: string; to: string; icon: LucideIcon; permission?: string };

/** The side menu. A new page gets an entry here, in the group it belongs to. */
const GROUPS: { label: string; items: Item[] }[] = [
  {
    label: "Workspace",
    items: [
      { title: "Overview", to: "/", icon: LayoutDashboard },
      { title: "Projects", to: "/projects", icon: FolderKanban },
      { title: "Releases", to: "/releases", icon: Rocket },
      { title: "Audit log", to: "/audit", icon: ScrollText, permission: "audit.view" },
    ],
  },
  {
    label: "Connections",
    items: [
      { title: "Salesforce orgs", to: "/settings/orgs", icon: Cloud },
      { title: "Repositories", to: "/settings/repositories", icon: GitBranch },
    ],
  },
  {
    label: "Administration",
    items: [
      { title: "Users", to: "/users", icon: Users },
      { title: "Single sign-on", to: "/settings/sso", icon: KeyRound, permission: "users.manage" },
    ],
  },
  { label: "Account", items: [{ title: "Security", to: "/security", icon: UserCog }] },
];

/** The operator console's menu: workspaces and the operators' own audit log, nothing inside a workspace. */
const OPERATOR_GROUPS: { label: string; items: Item[] }[] = [
  {
    label: "Platform",
    items: [
      { title: "Workspaces", to: "/operator", icon: Building2 },
      { title: "Operator audit log", to: "/operator/audit", icon: ScrollText },
    ],
  },
];

function initials(name: string): string {
  const parts = name.split(/[\s@._-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? "")).toUpperCase() || "?";
}

type Frame = {
  /** Where the logo leads, and what the first menu entry is matched against exactly. */
  home: string;
  name: string;
  subtitle: string;
  groups: { label: string; items: Item[] }[];
  person?: { name: string; detail: string } | undefined;
};

function AppSidebar({ home, name, subtitle, groups, person }: Frame) {
  const pathname = useLocation({ select: (location) => location.pathname });
  const { setOpenMobile } = useSidebar();
  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" asChild tooltip={name}>
              <Link to={home} onClick={() => setOpenMobile(false)}>
                <span className="flex aspect-square size-8 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
                  <ShieldCheck size={18} aria-hidden="true" />
                </span>
                <span className="grid flex-1 text-left leading-tight">
                  <span className="truncate font-semibold text-sidebar-accent-foreground">
                    {name}
                  </span>
                  <span className="truncate text-xs text-sidebar-foreground/70">{subtitle}</span>
                </span>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <nav aria-label="Main">
          {groups.map((group) => (
            <SidebarGroup key={group.label}>
              <SidebarGroupLabel className="text-sidebar-foreground/60">
                {group.label}
              </SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  {group.items.map((item) => {
                    const active =
                      item.to === home ? pathname === home : pathname.startsWith(item.to);
                    return (
                      <SidebarMenuItem key={item.to}>
                        <SidebarMenuButton
                          asChild
                          isActive={active}
                          tooltip={item.title}
                          className="data-[active=true]:bg-sidebar-primary data-[active=true]:text-sidebar-primary-foreground data-[active=true]:hover:bg-sidebar-primary data-[active=true]:hover:text-sidebar-primary-foreground"
                        >
                          <Link
                            to={item.to}
                            aria-current={active ? "page" : undefined}
                            onClick={() => setOpenMobile(false)}
                          >
                            <item.icon aria-hidden="true" />
                            <span>{item.title}</span>
                          </Link>
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                    );
                  })}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          ))}
        </nav>
      </SidebarContent>
      {person && (
        <SidebarFooter>
          <div className="flex items-center gap-3 rounded-lg p-2 group-data-[collapsible=icon]:p-0">
            <span
              aria-hidden="true"
              className="flex size-8 shrink-0 items-center justify-center rounded-full bg-sidebar-accent text-xs font-semibold text-sidebar-accent-foreground"
            >
              {initials(person.name)}
            </span>
            <span className="grid min-w-0 flex-1 leading-tight group-data-[collapsible=icon]:hidden">
              <span className="truncate text-sm font-medium text-sidebar-accent-foreground">
                {person.name}
              </span>
              <span className="truncate text-xs capitalize text-sidebar-foreground/70">
                {person.detail}
              </span>
            </span>
          </div>
        </SidebarFooter>
      )}
      <SidebarRail />
    </Sidebar>
  );
}

function ShellFrame({
  context,
  session,
  children,
  ...frame
}: Frame & { context?: ReactNode; session: ReactNode; children: ReactNode }) {
  return (
    <SidebarProvider>
      <AppSidebar {...frame} />
      <div className="flex min-h-svh min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-10 flex min-h-14 flex-wrap items-center gap-x-3 gap-y-1 border-b bg-background/85 px-3 py-2 backdrop-blur sm:px-5">
          <SidebarTrigger aria-label="Toggle menu" />
          {context && (
            <span className="min-w-0 truncate border-l pl-3 text-sm font-medium">{context}</span>
          )}
          {session}
        </header>
        {children}
      </div>
    </SidebarProvider>
  );
}

/** The frame around every signed-in page: side menu, top bar, then the page. */
export function AppShell({ children }: { children: ReactNode }) {
  const me = useQuery(meQuery);
  const permissions = me.data?.permissions ?? [];
  const user = me.data?.user;
  return (
    <ShellFrame
      home="/"
      name="Deployment Helper"
      subtitle="Salesforce production"
      groups={GROUPS.map((group) => ({
        ...group,
        items: group.items.filter(
          (item) => !item.permission || permissions.includes(item.permission),
        ),
      }))}
      person={
        user && {
          name: user.name ?? user.email,
          detail:
            user.projectAccess === "selected"
              ? "Selected projects"
              : user.role.replaceAll("_", " "),
        }
      }
      context={me.data?.tenant.name}
      session={<SessionMenu />}
    >
      {children}
    </ShellFrame>
  );
}

/** The same frame for the operator console, which has its own session and its own menu. */
export function OperatorShell({ children }: { children: ReactNode }) {
  const me = useQuery(operatorMeQuery);
  const operator = me.data?.operator;
  return (
    <ShellFrame
      home="/operator"
      name="Operator console"
      subtitle="Platform staff only"
      groups={OPERATOR_GROUPS}
      person={operator && { name: operator.name ?? operator.email, detail: "Platform operator" }}
      context="All workspaces"
      session={<OperatorSessionMenu />}
    >
      {children}
    </ShellFrame>
  );
}
