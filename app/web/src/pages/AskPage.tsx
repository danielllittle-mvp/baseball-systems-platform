import { useState } from 'react';
import { Badge, Card, ErrorState } from '../components/ui';
import { api, type AssistantAnswer } from '../lib/api';
import { useClub } from '../lib/club';

const EXAMPLES = [
  'Which team outperformed its Pythagorean record the most last season?',
  'Who led the majors in OPS among qualified hitters last season?',
  'How has my club’s winning percentage changed over the last five seasons?',
  'Are any data quality checks failing right now?',
];

/** Natural-language questions answered by an AI model that can only call the API's read-only tools. */
export function AskPage() {
  const { config, homeClub } = useClub();
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<AssistantAnswer | null>(null);
  const [error, setError] = useState<Error | null>(null);

  const ask = async (q: string) => {
    const text = homeClub ? q.replace('my club', homeClub.franchiseName) : q;
    setQuestion(text);
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      setResult(await api.ask(text));
    } catch (e) {
      setError(e as Error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-semibold text-slate-900">Ask the data</h1>
        <p className="text-sm text-slate-600">
          Answers come only from published GOLD data.  The model calls the same read-only, validated queries as this app;
          it cannot write SQL or change anything, and every lookup it made is listed with the answer.
        </p>
      </div>
      {config && !config.assistantEnabled && (
        <div className="rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          The assistant is turned off for this deployment.  An administrator enables it by setting ANTHROPIC_API_KEY on the API server.
        </div>
      )}
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (question.trim().length >= 3) void ask(question.trim()); }}>
        <input
          aria-label="Question"
          className="flex-1 rounded-md border border-slate-300 px-3 py-2 text-sm shadow-sm focus:border-field focus:outline-none"
          placeholder="Ask about players, teams, standings, leaders, or data health"
          maxLength={500}
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
        />
        <button type="submit" disabled={busy || !config?.assistantEnabled}
          className="rounded-md bg-field px-4 py-2 text-sm font-medium text-white disabled:opacity-40">
          {busy ? 'Thinking…' : 'Ask'}
        </button>
      </form>
      <div className="flex flex-wrap gap-2">
        {EXAMPLES.map((ex) => (
          <button key={ex} type="button" disabled={busy || !config?.assistantEnabled} onClick={() => void ask(ex)}
            className="rounded-full border border-slate-300 bg-white px-3 py-1 text-xs text-slate-700 hover:border-field disabled:opacity-40">
            {ex.replace('my club', homeClub?.franchiseName ?? 'my club')}
          </button>
        ))}
      </div>
      {error && <ErrorState error={error} />}
      {result && (
        <Card title="Answer">
          <p className="whitespace-pre-wrap text-sm leading-6 text-slate-800">{result.answer}</p>
          {result.toolCalls.length > 0 && (
            <div className="mt-4 border-t border-slate-100 pt-3">
              <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Lookups used</div>
              <ul className="space-y-1 text-xs">
                {result.toolCalls.map((c, i) => (
                  <li key={i} className="flex items-center gap-2">
                    <Badge tone={c.ok ? 'green' : 'red'}>{c.ok ? 'ok' : 'rejected'}</Badge>
                    <code className="text-slate-700">{c.name}({JSON.stringify(c.input)})</code>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
