import { benchmark, baselineFor, compareModel, grade, prompt, tasks } from './benchmark.mjs';
import { core, coreTasks, gradeCore } from './core-benchmark.mjs';
import { gradeReasoning, reasoning, reasoningTasks } from './reasoning-benchmark.mjs';

const mmluProfile = Object.freeze({
  benchmark,
  tasks,
  prompt,
  settings: () => benchmark.settings,
  grade: (content, task) => grade(content, task.expected),
  caseFields: task => ({ expected: task.expected }),
  compare: model => compareModel(model.cases, baselineFor(model.id)),
  tokenLimitField: model => model.supported ? model.tokenLimitField : null,
});

const coreProfile = Object.freeze({
  benchmark: core,
  tasks: coreTasks,
  prompt: task => task.text,
  settings: task => task.settings,
  grade: gradeCore,
  caseFields: () => ({}),
  compare: () => ({ status: 'no_baseline' }),
  tokenLimitField: mmluProfile.tokenLimitField,
});

const reasoningProfile = Object.freeze({
  benchmark: reasoning,
  tasks: reasoningTasks,
  prompt: task => task.text,
  settings: task => task.settings,
  grade: gradeReasoning,
  caseFields: () => ({}),
  compare: () => ({ status: 'no_baseline' }),
  tokenLimitField: model => model.reasoningTokenLimitField,
  maxModels: 1,
});

const standardProfiles = Object.freeze([mmluProfile, coreProfile]);
const withPilot = Object.freeze([...standardProfiles, reasoningProfile]);

export function getProfiles(enablePilot) {
  return enablePilot ? withPilot : standardProfiles;
}

export function getProfile(profiles, id = benchmark.id) {
  return profiles.find(profile => profile.benchmark.id === id);
}

export function describeProfile(profile) {
  return {
    id: profile.benchmark.id,
    casesPerModel: profile.tasks.length,
    maxOutputTokensPerModel: profile.tasks.reduce((sum, task) => sum + profile.settings(task).max_completion_tokens, 0),
    ...(profile.maxModels ? { maxModels: profile.maxModels } : {}),
  };
}
