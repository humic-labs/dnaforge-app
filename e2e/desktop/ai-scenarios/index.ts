import { createMockTextResponse, createMockToolResponse } from '../helpers/ai-test-helpers';
import type { ScenarioAssertion } from './assertions';

export { assertScenario, assertAllScenario, type ScenarioAssertion } from './assertions';
export {
  waitForCompletion,
  assertSubstantiveResponse,
  assertNoGhostReferences,
  assertToolResultContent,
} from './heuristics';

type MockResponse =
  | {
      type: 'tool';
      toolCalls: Array<{ name: string; input: Record<string, unknown> }>;
      text?: string;
    }
  | { type: 'text'; text: string };

export interface ChatScenario {
  name: string;
  description: string;
  turns: Array<{
    userMessage: string;
    mockResponses: MockResponse[];
    approveMutation?: string;
    skipExpandAfterTurn?: boolean;
  }>;
  expectedAssistantMessages: number;
  assertions: ScenarioAssertion[];
}

export function createChatScenarios(documentId: string): ChatScenario[] {
  return [
    {
      name: 'interleave-2-tools',
      description:
        'Tests text + tool + text + tool + text interleaving. ' +
        'Verifies correct message ordering when the model alternates between text and tool calls.',
      turns: [
        {
          userMessage: 'List my files and then read the first one',
          mockResponses: [
            createMockToolResponse(
              [{ name: 'list_files', input: { path: '.' } }],
              'Let me check your workspace files.'
            ),
            createMockToolResponse(
              [{ name: 'get_sequence', input: { documentId } }],
              'I found some files. Let me read the first one.'
            ),
            createMockTextResponse(
              'I found pUC19.gb in your workspace. It is a 2686 bp cloning vector.'
            ),
          ],
        },
      ],
      expectedAssistantMessages: 1,
      assertions: [
        { type: 'noErrorState' },
        { type: 'textContains', substring: 'pUC19' },
        { type: 'textContains', substring: '2686' },
      ],
    },

    {
      name: 'ref-chip-at-tool-position',
      description:
        'Tests that create_reference tool calls produce reference chips at the tool ' +
        'position automatically. The AI never writes [[ref:...]] tokens — chips render inline.',
      turns: [
        {
          userMessage: 'What sequences do I have?',
          mockResponses: [
            createMockToolResponse(
              [
                {
                  name: 'create_reference',
                  input: {
                    entityType: 'sequence',
                    displayLabel: 'pUC19',
                    documentId,
                  },
                },
              ],
              'Let me catalog your sequences.'
            ),
          ],
        },
      ],
      expectedAssistantMessages: 1,
      assertions: [
        { type: 'noErrorState' },
        { type: 'toolCardHidden', toolName: 'create_reference' },
        { type: 'textNotContains', substring: '[[ref:' },
      ],
    },

    {
      name: 'hallucinated-ref-tokens',
      description:
        'When the AI writes [[ref:ref_1]] without calling create_reference, ' +
        'the token must still render as a chip (showing [unknown reference]), not raw text. ' +
        'This catches the failure mode where the regex was too strict for non-UUID ref IDs.',
      turns: [
        {
          userMessage: 'List the files as references',
          mockResponses: [
            createMockTextResponse(
              'Here are the files:\n' +
                '- [[ref:ref_1]] - First file\n' +
                '- [[ref:ref_2]] - Second file\n' +
                '- [[ref:not-a-uuid]] - Third file'
            ),
          ],
        },
      ],
      expectedAssistantMessages: 1,
      assertions: [{ type: 'noErrorState' }, { type: 'textNotContains', substring: '[[ref:' }],
    },

    {
      name: 'empty-response',
      description:
        'Tests graceful handling when the model returns an empty text response. ' +
        'The UI should not crash or show error states.',
      turns: [
        {
          userMessage: 'Hello?',
          mockResponses: [createMockTextResponse('')],
        },
      ],
      expectedAssistantMessages: 1,
      assertions: [{ type: 'noErrorState' }],
    },

    {
      name: 'large-list-files',
      description:
        'Tests rendering of a tool call with many results. ' +
        'Verifies the tool result card renders and contains meaningful content.',
      turns: [
        {
          userMessage: 'Show me all files in my workspace',
          mockResponses: [
            createMockToolResponse([{ name: 'list_files', input: { path: '.' } }]),
            createMockTextResponse(
              'Your workspace contains 25 files across several directories: ' +
                'plasmids/ has 8 GenBank files, primers/ has 10 FASTA files, ' +
                'and notebooks/ has 7 Jupyter notebooks. ' +
                'Would you like me to read any of these?'
            ),
          ],
        },
      ],
      expectedAssistantMessages: 1,
      assertions: [
        { type: 'noErrorState' },
        { type: 'textContains', substring: '25 files' },
        { type: 'textNotContains', substring: 'error' },
      ],
    },

    {
      name: 'multi-turn-tool-chain',
      description:
        'Tests a two-turn conversation where the second turn builds on the first. ' +
        'Verifies message count and content across turns.',
      turns: [
        {
          userMessage: 'List my workspace files',
          mockResponses: [
            createMockToolResponse(
              [{ name: 'list_files', input: { path: '.' } }],
              'Let me check your workspace.'
            ),
            createMockTextResponse('I found 3 GenBank files: pUC19.gb, pBR322.gb, and pET28a.gb.'),
          ],
        },
        {
          userMessage: 'Read the first one',
          mockResponses: [
            createMockToolResponse(
              [{ name: 'get_sequence', input: { documentId } }],
              'Reading pUC19.gb for you.'
            ),
            createMockTextResponse(
              'pUC19 is a 2686 bp high-copy cloning vector with an ampicillin resistance gene.'
            ),
          ],
        },
      ],
      expectedAssistantMessages: 4,
      assertions: [{ type: 'noErrorState' }, { type: 'textContains', substring: 'pUC19' }],
    },

    {
      name: 'tool-list-files',
      description:
        'Triggers list_files tool and verifies the tool card is visible with ' +
        'data-tool-name="list_files" and the summary contains an item count.',
      turns: [
        {
          userMessage: 'What files are in my workspace?',
          mockResponses: [
            createMockToolResponse(
              [{ name: 'list_files', input: { path: '.' } }],
              'Let me check your workspace.'
            ),
            createMockTextResponse('Here are the files I found in your workspace.'),
          ],
        },
      ],
      expectedAssistantMessages: 1,
      assertions: [
        { type: 'noErrorState' },
        { type: 'toolCardVisible', toolName: 'list_files' },
        { type: 'toolResultSummaryContains', toolName: 'list_files', substring: 'items' },
      ],
    },

    {
      name: 'tool-get-sequence',
      description: 'Reads a registered sequence document and verifies the completed tool output.',
      turns: [
        {
          userMessage: 'Read the pUC19 plasmid file',
          mockResponses: [
            createMockToolResponse(
              [{ name: 'get_sequence', input: { documentId } }],
              'Reading pUC19.gb for you.'
            ),
            createMockTextResponse('pUC19 is a 2686 bp circular cloning vector.'),
          ],
        },
      ],
      expectedAssistantMessages: 1,
      assertions: [
        { type: 'noErrorState' },
        { type: 'toolCardVisible', toolName: 'get_sequence' },
        {
          type: 'toolOutputMatches',
          toolName: 'get_sequence',
          output: { documentId, length: 2686, exists: true },
        },
      ],
    },

    {
      name: 'tool-find-features',
      description:
        'Triggers find_features tool and verifies the tool card shows ' + 'a feature match count.',
      turns: [
        {
          userMessage: 'What features does pUC19 have?',
          mockResponses: [
            createMockToolResponse(
              [{ name: 'find_features', input: { documentId } }],
              'Let me search for features in pUC19.'
            ),
            createMockTextResponse(
              'pUC19 has several annotated features including CDS and promoter regions.'
            ),
          ],
        },
      ],
      expectedAssistantMessages: 1,
      assertions: [
        { type: 'noErrorState' },
        { type: 'toolCardVisible', toolName: 'find_features' },
        { type: 'toolResultSummaryContains', toolName: 'find_features', substring: 'Found' },
        { type: 'toolResultSummaryContains', toolName: 'find_features', substring: 'features' },
      ],
    },

    {
      name: 'tool-create-reference',
      description:
        'Triggers create_reference tool and verifies the tool card is HIDDEN ' +
        '(create_reference is filtered from display) and a reference chip appears.',
      turns: [
        {
          userMessage: 'Show me a reference to pUC19',
          mockResponses: [
            createMockToolResponse(
              [
                {
                  name: 'create_reference',
                  input: {
                    entityType: 'sequence',
                    displayLabel: 'pUC19',
                    documentId,
                  },
                },
              ],
              'Creating a reference to pUC19.'
            ),
          ],
        },
      ],
      expectedAssistantMessages: 1,
      assertions: [
        { type: 'noErrorState' },
        { type: 'toolCardHidden', toolName: 'create_reference' },
      ],
    },

    {
      name: 'tool-get-workspace',
      description: 'Triggers get_workspace tool and verifies the tool card shows panel/tab info.',
      turns: [
        {
          userMessage: 'What tabs do I have open?',
          mockResponses: [
            createMockToolResponse(
              [{ name: 'get_workspace', input: {} }],
              'Let me check your workspace layout.'
            ),
            createMockTextResponse('You currently have the AI chat tab open.'),
          ],
        },
      ],
      expectedAssistantMessages: 1,
      assertions: [
        { type: 'noErrorState' },
        { type: 'toolCardVisible', toolName: 'get_workspace' },
        { type: 'toolResultSummaryContains', toolName: 'get_workspace', substring: 'Project' },
        { type: 'toolResultSummaryContains', toolName: 'get_workspace', substring: 'tab' },
      ],
    },

    {
      name: 'tool-open-tab',
      description:
        'Triggers open_tab tool to open a sequence tab and verifies a new tab ' +
        'appears in the tab bar.',
      turns: [
        {
          userMessage: 'Open pUC19 in a new tab',
          mockResponses: [
            createMockToolResponse(
              [
                {
                  name: 'open_tab',
                  input: {
                    type: 'sequence',
                    entityId: documentId,
                    label: 'pUC19.gb',
                  },
                },
              ],
              'Opening pUC19 for you.'
            ),
            createMockTextResponse('I have opened pUC19.gb in a new tab.'),
          ],
        },
      ],
      expectedAssistantMessages: 1,
      assertions: [
        { type: 'noErrorState' },
        { type: 'toolCardVisible', toolName: 'open_tab' },
        { type: 'toolResultSummaryContains', toolName: 'open_tab', substring: 'Opened' },
        { type: 'tabOpened', label: 'pUC19' },
      ],
    },

    {
      name: 'tool-close-tab',
      description:
        'Two-turn scenario: first opens a tab via open_tab, then closes it via close_tab. ' +
        'Verifies tab count decreases after close.',
      turns: [
        {
          userMessage: 'Open pUC19 in a tab',
          skipExpandAfterTurn: true,
          mockResponses: [
            createMockToolResponse(
              [
                {
                  name: 'open_tab',
                  input: {
                    type: 'sequence',
                    entityId: documentId,
                    label: 'pUC19.gb',
                  },
                },
              ],
              'Opening pUC19.'
            ),
            createMockTextResponse('pUC19.gb is now open.'),
          ],
        },
        {
          userMessage: 'Close the current tab',
          mockResponses: [
            createMockToolResponse([{ name: 'close_tab', input: {} }], 'Closing the active tab.'),
            createMockTextResponse('Done, I closed the active tab.'),
          ],
        },
      ],
      expectedAssistantMessages: 2,
      assertions: [
        { type: 'noErrorState' },
        { type: 'toolCardVisible', toolName: 'close_tab' },
        { type: 'toolResultSummaryContains', toolName: 'close_tab', substring: 'Closed' },
      ],
    },

    {
      name: 'tool-get-file-changes',
      description:
        'Triggers get_file_changes tool and verifies the tool card renders. ' +
        'In browser-only mode the shell mock returns empty output, so the tool ' +
        'may report an error or zero changes — either way the card must be visible.',
      turns: [
        {
          userMessage: 'What files have changed recently?',
          mockResponses: [
            createMockToolResponse(
              [{ name: 'get_file_changes', input: {} }],
              'Let me check for recent changes.'
            ),
            createMockTextResponse('I checked the git status for your workspace.'),
          ],
        },
      ],
      expectedAssistantMessages: 1,
      assertions: [
        { type: 'noErrorState' },
        { type: 'toolCardVisible', toolName: 'get_file_changes' },
        { type: 'toolResultNonEmpty', toolName: 'get_file_changes' },
      ],
    },
  ];
}
