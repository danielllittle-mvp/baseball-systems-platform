import { DataTable } from '../components/DataTable';
import { Badge, Card, ErrorState, Loading, Stat } from '../components/ui';
import { api, type OpsSummary } from '../lib/api';
import { date, dateTime, int } from '../lib/format';
import { useAsync } from '../lib/hooks';

type DQ = OpsSummary['dataQuality'][number];

/** What a data engineer checks first each morning: did the data arrive, reconcile, pass checks, and publish? */
export function DataHealthPage() {
  const state = useAsync((s) => api.opsSummary(s), []);
  if (state.error) return <ErrorState error={state.error} onRetry={state.reload} />;
  if (!state.data) return <Loading />;
  const { freshness, runs, dataQuality, reconciliation, feeds, idExceptions } = state.data;
  const failing = dataQuality.filter((d) => d.status === 'FAIL');
  const mismatches = reconciliation.reduce((n, r) => n + r.mismatches, 0);
  const lastRun = runs[0];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-slate-900">Data health</h1>
        <p className="text-sm text-slate-600">From OPS.* tables written by every pipeline run.</p>
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Last pipeline run" value={lastRun ? <Badge tone={lastRun.status === 'SUCCEEDED' ? 'green' : 'red'}>{lastRun.status}</Badge> : '—'}
          hint={lastRun ? `${lastRun.pipeline} · ${dateTime(lastRun.finishedAt ?? lastRun.startedAt)}` : undefined} />
        <Stat label="Data quality checks" value={`${dataQuality.length - failing.length} / ${dataQuality.length} pass`}
          hint={failing.length ? `${failing.filter((f) => f.severity === 'ERROR').length} blocking` : 'All passing'} />
        <Stat label="Reconciliation" value={mismatches === 0 ? 'Matched' : `${mismatches} mismatches`}
          hint={reconciliation[0] ? `Batch ${reconciliation[0].batchId}` : undefined} />
        <Stat label="Id exceptions" value={int(idExceptions.reduce((n, e) => n + e.players, 0))} hint="Awaiting data steward review" />
      </div>

      <Card title="Data quality (latest run)">
        <DataTable<DQ> dense rows={dataQuality} rowKey={(d) => d.checkName}
          columns={[
            { key: 'status', header: 'Status', value: (d) => d.status,
              render: (d) => <Badge tone={d.status === 'PASS' ? 'green' : d.severity === 'ERROR' ? 'red' : 'amber'}>{d.status}</Badge> },
            { key: 'sev', header: 'Severity', value: (d) => d.severity },
            { key: 'name', header: 'Check', value: (d) => d.checkName, render: (d) => <span title={d.description}>{d.checkName}</span> },
            { key: 'table', header: 'Table', value: (d) => d.tableName },
            { key: 'rows', header: 'Failing rows', value: (d) => d.failingRows, align: 'right' },
            { key: 'thr', header: 'Threshold', value: (d) => d.threshold, align: 'right' },
          ]} />
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Source-to-target reconciliation (SQL Server vs. BRONZE)">
          <DataTable dense rows={reconciliation} rowKey={(r) => r.tableName}
            columns={[
              { key: 't', header: 'Table', value: (r) => r.tableName },
              { key: 'c', header: 'Checks', value: (r) => r.checks, align: 'right' },
              { key: 'm', header: 'Mismatches', value: (r) => r.mismatches, align: 'right',
                render: (r) => <Badge tone={r.mismatches ? 'red' : 'green'}>{r.mismatches}</Badge> },
            ]} />
        </Card>
        <Card title="Published GOLD tables">
          <DataTable dense rows={freshness} rowKey={(r) => `${r.tableName}-${r.source}`}
            columns={[
              { key: 't', header: 'Table', value: (r) => r.tableName },
              { key: 's', header: 'Source', value: (r) => r.source,
                render: (r) => (r.lineage === 'UPSTREAM' ? <span title={`through ${r.via ?? ''}`}>{r.source} (via)</span> : r.source) },
              { key: 'd', header: 'Data as of', value: (r) => r.sourceEffectiveDate,
                render: (r) => (r.sourceEffectiveDateMin && r.sourceEffectiveDateMin !== r.sourceEffectiveDate
                  ? `${date(r.sourceEffectiveDateMin)} – ${date(r.sourceEffectiveDate)}` : date(r.sourceEffectiveDate)) },
              { key: 'i', header: 'Inputs', value: (r) => r.receivedInputs ?? null,
                render: (r) => (r.expectedInputs
                  ? <Badge tone={r.completionStatus === 'COMPLETE' ? 'green' : 'red'}>{r.receivedInputs}/{r.expectedInputs}</Badge>
                  : '—') },
              { key: 'x', header: 'Built', value: (r) => r.transformedAt, render: (r) => dateTime(r.transformedAt) },
              { key: 'p', header: 'Published', value: (r) => r.publishedAt, render: (r) => dateTime(r.publishedAt) },
              { key: 'n', header: 'Rows', value: (r) => r.rowCount, render: (r) => int(r.rowCount), align: 'right' },
            ]} />
        </Card>
        <Card title="Vendor feed arrivals">
          <DataTable dense rows={feeds} rowKey={(f) => `${f.feed}-${f.feedDate}-${f.status}`}
            columns={[
              { key: 'f', header: 'Feed', value: (f) => f.feed },
              { key: 'd', header: 'Date', value: (f) => f.feedDate },
              { key: 's', header: 'Status', value: (f) => f.status,
                render: (f) => <Badge tone={f.status === 'ACCEPTED' ? 'green' : 'red'}>{f.status}</Badge> },
              { key: 'n', header: 'Rows', value: (f) => f.rowCount, render: (f) => int(f.rowCount), align: 'right' },
            ]} />
        </Card>
        <Card title="Player identifier exceptions">
          <DataTable dense rows={idExceptions} rowKey={(e) => e.exceptionReason}
            columns={[
              { key: 'r', header: 'Reason', value: (e) => e.exceptionReason },
              { key: 'n', header: 'Players', value: (e) => e.players, align: 'right' },
            ]} />
        </Card>
      </div>

      <Card title="Recent pipeline runs">
        <DataTable dense rows={runs} rowKey={(r) => r.runId}
          columns={[
            { key: 'p', header: 'Pipeline', value: (r) => r.pipeline },
            { key: 'b', header: 'Batch', value: (r) => r.batchId },
            { key: 's', header: 'Status', value: (r) => r.status,
              render: (r) => <Badge tone={r.status === 'SUCCEEDED' ? 'green' : r.status === 'RUNNING' ? 'slate' : 'red'}>{r.status}</Badge> },
            { key: 'by', header: 'Triggered by', value: (r) => r.triggeredBy },
            { key: 'at', header: 'Started', value: (r) => r.startedAt, render: (r) => dateTime(r.startedAt) },
          ]} />
      </Card>
    </div>
  );
}
