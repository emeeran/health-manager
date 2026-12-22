// The top-level list pages: members, providers, reminders, notifications.

import { Link, useNavigate } from "react-router-dom";
import { Bell, BellRing, CheckCheck, Hospital, Repeat, Users } from "lucide-react";
import { Button } from "@groot/ui/button";
import { Card } from "@groot/ui/card";
import { Badge } from "@groot/ui/badge";
import { EmptyState } from "@groot/ui/empty-state";
import { LoadingState } from "@groot/ui/loading-spinner";
import { listRowClass } from "@groot/ui/list-row";
import { apiClient } from "@groot/shell/lib/api";
import { useAction } from "@groot/shell/lib/feedback";
import { PageLayout } from "@groot/shell/components/layout/PageLayout";
import { cn } from "@groot/ui/lib/utils";
import { ResourceSection } from "../components/ResourceSection";
import {
  HEALTH,
  memberFields,
  numericIds,
  providerFields,
  reminderFields,
  useMembers,
  useNotifications,
} from "../lib/health";
import { age, formatDateTime, humanize } from "../lib/format";
import type { Member, Provider, Reminder } from "../lib/types";

export function MembersPage() {
  return (
    <PageLayout title="Members" description="The people whose health you look after">
      <ResourceSection<Member>
        noun="member"
        path="/members"
        fields={memberFields}
        icon={Users}
        empty="No family members yet"
        render={(m) => (
          <Link to={`/members/${m.id}`} className="block">
            <span className="font-medium">{m.name}</span>
            <span className="ml-2 text-sm text-muted-foreground">
              {humanize(m.relationship)}
              {m.birthDate && ` · ${age(m.birthDate)}`}
              {m.bloodGroup && ` · ${m.bloodGroup}`}
            </span>
          </Link>
        )}
      />
    </PageLayout>
  );
}

export function ProvidersPage() {
  return (
    <PageLayout title="Providers" description="Doctors, clinics and hospitals">
      <ResourceSection<Provider>
        noun="provider"
        path="/providers"
        fields={providerFields}
        icon={Hospital}
        render={(p) => (
          <div>
            <span className="font-medium">{p.name}</span>
            <span className="ml-2 text-sm text-muted-foreground">
              {[p.specialty, p.hospital, p.phone].filter(Boolean).join(" · ")}
            </span>
          </div>
        )}
      />
    </PageLayout>
  );
}

export function RemindersPage() {
  const members = useMembers();
  const names = new Map((members.data ?? []).map((m) => [m.id, m.name]));
  return (
    <PageLayout title="Reminders" description="Notified in the app (and by Pushover, when set up) when due">
      <ResourceSection<Reminder>
        noun="reminder"
        path="/reminders"
        fields={reminderFields(members.data)}
        toPayload={(p) => numericIds(p, "memberId")}
        icon={BellRing}
        render={(r) => (
          <div className={cn(r.done && "text-muted-foreground line-through")}>
            <span className="font-medium">{r.title}</span>
            <span className="ml-2 text-sm text-muted-foreground">
              {formatDateTime(r.remindAt)}
              {r.memberId && ` · ${names.get(r.memberId) ?? ""}`}
            </span>
            {r.repeat !== "none" && (
              <Badge variant="secondary" className="ml-2">
                <Repeat className="size-3" /> {r.repeat}
              </Badge>
            )}
          </div>
        )}
      />
    </PageLayout>
  );
}

export function NotificationsPage() {
  const { data, isLoading } = useNotifications();
  const navigate = useNavigate();
  const readAll = useAction(() => apiClient.post("/notifications/read-all"), {
    fallback: "Unable to mark as read",
    invalidate: [[...HEALTH]],
  });
  const open = useAction(
    async (n: { id: number; link: string | null }) => {
      await apiClient.post(`/notifications/${n.id}/read`);
      if (n.link) navigate(n.link);
    },
    { fallback: "Unable to open", invalidate: [[...HEALTH]] },
  );
  return (
    <PageLayout
      title="Notifications"
      actions={
        <Button variant="outline" size="sm" onClick={() => void readAll.run()} disabled={readAll.isPending}>
          <CheckCheck className="size-4" />
          Mark all read
        </Button>
      }
    >
      {isLoading ? (
        <LoadingState />
      ) : !data?.length ? (
        <Card>
          <EmptyState icon={Bell} title="No notifications" description="Due reminders and tomorrow's appointments show here." />
        </Card>
      ) : (
        <Card className="overflow-hidden p-0">
          <ul className="divide-y divide-border">
            {data.map((n) => (
              <li key={n.id}>
                <button type="button" onClick={() => void open.run(n)} className={cn(listRowClass, "w-full text-left")}>
                  <span className={cn("size-2 rounded-full", n.readAt ? "bg-transparent" : "bg-primary")} />
                  <span className="min-w-0 flex-1">
                    <span className={cn("block text-sm", !n.readAt && "font-medium")}>{n.title}</span>
                    {n.body && <span className="block text-xs text-muted-foreground">{n.body}</span>}
                  </span>
                  <span className="text-xs text-muted-foreground">{formatDateTime(n.createdAt)}</span>
                </button>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </PageLayout>
  );
}
