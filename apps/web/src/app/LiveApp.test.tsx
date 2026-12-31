import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { idleLiveWorkspace, LiveFakeRepository } from '../test/liveRepository';
import { LiveApp } from './LiveApp';
import { parseRoute, projectHref } from './route';

const ID = 'prj_1';
const project = { id: ID, name: 'Shortener', phase: 'sprint_active', paused: false, badge: 'RUNNING', lastActivity: Date.now(), spentUsd: 0.5, budgetUsd: 3, needsRecovery: false, pendingApprovals: 0 };
const task = { id: 'T-1', title: 'Parse links', lane: 'backend', stage: 'working', sprintId: 's1', assignedAgentId: 'dev-01', branch: 'af/T-1', mergeSha: null, attempts: 1, dependsOn: [], spec: { acceptance: ['pytest passes'] } };
const agent = { id: 'dev-01', role: 'developer', displayName: 'Dev One', lane: 'backend', mode: 'development', status: 'working', modelProfile: 'dev', skills: [], taskId: 'T-1', worktreePath: null, doing: 'writing tests', tokensIn: 10, tokensCached: 0, tokensOut: 5, costUsd: 0 };
const state = (phase = 'sprint_active') => ({ project: { ...project, phase, problemStatement: '# Shortener\n\nShorten links.', repoPath: '/repo', sourceType: 'greenfield', degradedModes: [], integratedSha: null, sprint: null }, agents: [agent], tasks: [task], approvals: [], lastSeq: 1 });

let answers: Record<string, unknown>;
let posts: { path: string; body: unknown }[];

beforeEach(() => {
  window.location.hash = '';
  posts = [];
  answers = { '/api/projects': [project], [`/api/projects/${ID}/state`]: state(), [`/api/projects/${ID}/overview`]: { started: true, wizard: null, agreements: null, sprintPlan: null, sprints: [] } };
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const path = String(input).split('?')[0];
    if (init?.method === 'POST') { posts.push({ path, body: JSON.parse(String(init.body)) }); return Response.json({ data: { id: ID } }); }
    if (path === '/gw/commands') return Response.json([{ name: 'pause', summary: 'pause the project', project: true, runs: true }]);
    return path in answers ? Response.json({ data: answers[path] }) : Response.json({ error: { message: `no ${path}` } }, { status: 404 });
  }));
});
afterEach(() => { vi.unstubAllGlobals(); window.location.hash = ''; });

const open = (hash = '') => { window.location.hash = hash; return render(<LiveApp repository={new LiveFakeRepository({ ...idleLiveWorkspace(ID), phaseId: hash.includes('kick') ? 'kickoff' : 'build' })} baseUrl="" />); };

describe('addresses', () => {
  it('round-trip, and anything unknown is the project list', () => {
    expect(parseRoute(projectHref('a b', 'workbench', 'memory', 'decisions/0001.md'))).toEqual({ page: 'project', id: 'a b', view: 'workbench', section: 'memory', item: 'decisions/0001.md' });
    expect(parseRoute('#/p/x/nonsense')).toMatchObject({ view: 'genui' });
    expect(parseRoute('#/what')).toEqual({ page: 'projects' });
    expect(parseRoute('#/p/%E0%A4%A')).toMatchObject({ page: 'project' });
  });
});

describe('the live app', () => {
  it('lists the projects and pauses one', async () => {
    open();
    expect(await screen.findByRole('link', { name: 'Shortener' })).toHaveAttribute('href', projectHref(ID));
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    await waitFor(() => expect(posts).toEqual([{ path: `/api/projects/${ID}/pause`, body: {} }]));
  });

  it('creates a project in a folder and starts it, but not before it is described', async () => {
    open('#/new');
    fireEvent.click(await screen.findByRole('button', { name: 'Create and start the team' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Give the project a name.');
    fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'Shortener' } });
    fireEvent.change(screen.getByLabelText(/^Problem/), { target: { value: 'Shorten long links from a CLI.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Folder on this computer' }));
    fireEvent.change(screen.getByLabelText(/^Folder/), { target: { value: 'C:/work/short' } });
    fireEvent.click(screen.getByLabelText(/Work directly in this folder/));
    fireEvent.click(screen.getByRole('button', { name: 'Create and start the team' }));
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[0].body).toEqual({ name: 'Shortener', problemStatement: 'Shorten long links from a CLI.', source: { type: 'local_dir', path: 'C:/work/short' }, workspaceMode: 'in_place', documents: [], datasets: [], constraints: '' });
    expect(posts[1].path).toBe(`/api/projects/${ID}/start`);
    await waitFor(() => expect(window.location.hash).toBe(projectHref(ID)));
  });

  it('shows the board, and moves a task to someone else from its panel', async () => {
    answers[`/api/projects/${ID}/state`] = { ...state(), agents: [agent, { ...agent, id: 'dev-02', displayName: 'Dev Two' }] };
    open(projectHref(ID, 'workbench', 'board', 'T-1'));
    const panel = await screen.findByRole('complementary', { name: 'Task T-1' });
    expect(within(panel).getByText('pytest passes')).toBeInTheDocument();
    fireEvent.change(within(panel).getByLabelText('Give this task to'), { target: { value: 'dev-02' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Reassign' }));
    await waitFor(() => expect(posts).toEqual([{ path: `/api/projects/${ID}/tasks/T-1/reassign`, body: { agentId: 'dev-02' } }]));
  });

  it('starts a project that was only created, showing what was asked for', async () => {
    answers[`/api/projects/${ID}/state`] = state('initializing');
    answers[`/api/projects/${ID}/overview`] = { started: false, wizard: { constraints: 'Python only' }, agreements: null, sprintPlan: null, sprints: [] };
    open(`${projectHref(ID)}/kick`);
    fireEvent.click(await screen.findByRole('button', { name: 'Start the team' }));
    expect(screen.getByText('Python only')).toBeInTheDocument();
    await waitFor(() => expect(posts.map((p) => p.path)).toEqual([`/api/projects/${ID}/start`]));
  });

  it('runs a typed command from the palette', async () => {
    open(projectHref(ID, 'workbench', 'board'));
    await screen.findByRole('tab', { name: 'Workbench' });
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const input = await screen.findByLabelText('Search or type a command');
    fireEvent.change(input, { target: { value: 'pause' } });
    await screen.findByText('Run pause');
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(posts).toEqual([{ path: '/gw/commands', body: { line: 'pause', projectId: ID } }]));
  });
});
