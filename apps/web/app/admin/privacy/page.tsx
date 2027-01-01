"use client";
import Link from "next/link";
import { useApi } from "@/lib/useApi";
import { date, humanize } from "@/lib/format";
import { Alert, Badge, Card, CardHeader, EmptyState, PageHeader, Spinner, Table, Td, Th } from "@/components/ui";

type R = {
  purgeQueue: { id: string; name: string; deleted_at: string; purge_after: string | null }[];
  purged: { id: string; name: string; deleted_at: string; purged_at: string }[];
  expiredReview: { id: string; name: string; status: string; plan_name: string; effective_status: string; ended_at: string; days_since_end: number }[];
  retentionDaysAfterExpiry: number;
};

export default function PrivacyAdminPage() {
  const { data, error } = useApi<R>("/platform/privacy/retention");
  if (error) return <Alert tone="critical">{error}</Alert>;
  if (!data) return <Spinner />;
  return (
    <>
      <PageHeader title="Data retention" description="Deleted clients are erased automatically after their restore window (hourly job). Invoices and payments are kept as tax records. Retention periods are under Platform settings." />
      <div className="space-y-4">
        <Card>
          <CardHeader title="Deleted clients waiting to be erased" />
          {data.purgeQueue.length === 0 ? <EmptyState title="None" /> : (
            <Table stack>
              <thead><tr><Th>Client</Th><Th>Deleted</Th><Th>Erased after</Th></tr></thead>
              <tbody>{data.purgeQueue.map((t) => (
                <tr key={t.id}><Td><Link className="text-accent-300 hover:text-accent-400" href={`/admin/clients/${t.id}`}>{t.name}</Link></Td><Td label="Deleted">{date(t.deleted_at)}</Td><Td label="Erased after">{date(t.purge_after)}</Td></tr>
              ))}</tbody>
            </Table>
          )}
        </Card>
        <Card>
          <CardHeader title={`Expired more than ${data.retentionDaysAfterExpiry} days ago`}
            description="These clients' subscriptions ended long ago but their data is still kept. Nothing here is deleted automatically: contact the client, then delete the client if appropriate." />
          {data.expiredReview.length === 0 ? <EmptyState title="None" /> : (
            <Table stack>
              <thead><tr><Th>Client</Th><Th>Plan</Th><Th>Subscription</Th><Th>Ended</Th><Th>Days since</Th></tr></thead>
              <tbody>{data.expiredReview.map((t) => (
                <tr key={t.id}><Td><Link className="text-accent-300 hover:text-accent-400" href={`/admin/clients/${t.id}`}>{t.name}</Link></Td><Td label="Plan">{t.plan_name}</Td>
                  <Td label="Subscription"><Badge tone="critical">{humanize(t.effective_status)}</Badge></Td><Td label="Ended">{date(t.ended_at)}</Td><Td label="Days since">{t.days_since_end}</Td></tr>
              ))}</tbody>
            </Table>
          )}
        </Card>
        <Card>
          <CardHeader title="Recently erased" />
          {data.purged.length === 0 ? <EmptyState title="None yet" /> : (
            <Table stack>
              <thead><tr><Th>Client</Th><Th>Deleted</Th><Th>Erased</Th></tr></thead>
              <tbody>{data.purged.map((t) => <tr key={t.id}><Td>{t.name}</Td><Td label="Deleted">{date(t.deleted_at)}</Td><Td label="Erased">{date(t.purged_at)}</Td></tr>)}</tbody>
            </Table>
          )}
        </Card>
      </div>
    </>
  );
}
