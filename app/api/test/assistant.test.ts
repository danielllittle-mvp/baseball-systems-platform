// The assistant's tool loop, tested with a scripted stand-in for the model.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import request from 'supertest';
import { MAX_TOOL_ROUNDS } from '../src/assistant/assistant.js';
import type { DataSource } from '../src/db/types.js';
import { testApp } from './helpers.js';

type Block = { type: string; [k: string]: unknown };

/** Returns the scripted responses in order and records what the app sent. */
function scriptedClient(responses: { stop_reason: string; content: Block[] }[]) {
  const sent: { messages: { role: string; content: unknown }[]; tools: unknown[] }[] = [];
  let i = 0;
  return {
    sent,
    client: {
      messages: {
        create: async (body: { messages: { role: string; content: unknown }[]; tools: unknown[] }) => {
          sent.push(structuredClone(body));
          const r = responses[Math.min(i, responses.length - 1)]!;
          i += 1;
          return r;
        },
      },
    },
  };
}

let db: DataSource;
before(async () => ({ db } = await testApp()));
after(() => db.close());

test('answers by calling read-only tools and reports each call', async () => {
  const script = scriptedClient([
    { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'search_players', input: { q: 'henderson' } }] },
    { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't2', name: 'get_player', input: { player_id: 'hendegu01' } }] },
    { stop_reason: 'end_turn', content: [{ type: 'text', text: 'His MLBAM id is 683002.' }] },
  ]);
  const { app, db: own } = await testApp({ assistant: { client: script.client as never, model: 'test-model' } });
  const res = await request(app).post('/api/assistant').send({ question: 'What is the MLBAM id for Henderson?' }).expect(200);
  assert.equal(res.body.answer, 'His MLBAM id is 683002.');
  assert.deepEqual(res.body.toolCalls.map((c: { name: string }) => c.name), ['search_players', 'get_player']);
  // The tool result sent back to the model contains real data from GOLD.
  const lastUserTurn = script.sent[2]!.messages.at(-1)!;
  assert.match(JSON.stringify(lastUserTurn.content), /683002/);
  await own.close();
});

test('invalid tool input is refused without touching the database', async () => {
  const script = scriptedClient([
    { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'get_player', input: { player_id: "x' OR 1=1" } }] },
    { stop_reason: 'end_turn', content: [{ type: 'text', text: 'I could not find that player.' }] },
  ]);
  const { app, db: own } = await testApp({ assistant: { client: script.client as never, model: 'test-model' } });
  const res = await request(app).post('/api/assistant').send({ question: 'Who is x?' }).expect(200);
  assert.equal(res.body.toolCalls[0].ok, false);
  assert.match(JSON.stringify(script.sent[1]!.messages.at(-1)!.content), /Invalid input/);
  await own.close();
});

test('tool use is capped, then the model must answer without tools', async () => {
  const loop = { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't', name: 'list_franchises', input: {} }] };
  const script = scriptedClient([...Array(MAX_TOOL_ROUNDS).fill(loop), { stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] }]);
  const { app, db: own } = await testApp({ assistant: { client: script.client as never, model: 'test-model' } });
  await request(app).post('/api/assistant').send({ question: 'Loop forever please' }).expect(200);
  assert.equal(script.sent.length, MAX_TOOL_ROUNDS + 1);
  assert.deepEqual(script.sent.at(-1)!.tools, []);
  await own.close();
});

test('disabled without an API key', async () => {
  const { app, db: own } = await testApp();
  const res = await request(app).post('/api/assistant').send({ question: 'Hello there' }).expect(503);
  assert.match(res.body.error, /ANTHROPIC_API_KEY/);
  await own.close();
});
