import { expect, test } from './evidence-fixtures';

test('@evidence agent-session boundary preserves explicit grounding policy', async ({
  desktopPage,
}) => {
  const runWithPolicy = async (policy: 'required' | 'not-required') =>
    desktopPage.evaluate(async (workspaceGrounding) => {
      const platformModulePath = '/src/platform/index.ts';
      const { platform } = (await import(/* @vite-ignore */ platformModulePath)) as {
        platform: () => {
          agentSession: {
            start: (request: unknown) => Promise<{
              ok: boolean;
              workspaceProvenance: {
                policy: 'required' | 'not-required';
                grounded: boolean;
                completedWorkspaceTools: string[];
              };
            }>;
          };
        };
      };
      return platform().agentSession.start({
        provider: 'codex-sdk',
        authorityProfileId: 'codex-sdk:app-supervised',
        prompt: 'inspect the workspace',
        cwd: workspaceGrounding === 'required' ? '/mock/test/workspace' : null,
        workspaceGrounding,
      });
    }, policy);

  await expect(runWithPolicy('required')).resolves.toMatchObject({
    ok: false,
    workspaceProvenance: {
      policy: 'required',
      grounded: false,
      completedWorkspaceTools: [],
    },
  });
  await expect(runWithPolicy('not-required')).resolves.toMatchObject({
    ok: false,
    workspaceProvenance: {
      policy: 'not-required',
      grounded: false,
      completedWorkspaceTools: [],
    },
  });
});
