// Mixed-vendor workflow: Claude and GPT answer the same question in parallel, then
// (pipeline) a Codex agent synthesizes a consensus from both. Demonstrates agent({vendor}).
//
// Run: fleet workflow examples/mixed-review.wf.js --args '{"q":"one word for the color of the sky"}'
const q = (args && args.q) || 'Reply with one word: a color.';

log(`asking both vendors: ${q}`);

// Fan out the SAME prompt to a Claude agent and a GPT (Codex) agent, concurrently.
const answers = await parallel([
  () => agent(`${q}  Answer in one short line only.`, { vendor: 'claude', model: 'sonnet', label: 'claude' }),
  () => agent(`${q}  Answer in one short line only.`, { vendor: 'codex', label: 'gpt' }),
]);

const [claudeAns, gptAns] = answers;
log(`claude said: ${claudeAns}`);
log(`gpt said: ${gptAns}`);

// Synthesize: ask a GPT agent to reconcile the two answers into one.
const consensus = await agent(
  `Two assistants answered "${q}".\nClaude: ${claudeAns}\nGPT: ${gptAns}\n` +
  `Reply with one short line: the consensus answer, and (parenthetical) whether they agreed.`,
  { vendor: 'codex', label: 'synth' }
);

return { question: q, claude: claudeAns, gpt: gptAns, consensus };

