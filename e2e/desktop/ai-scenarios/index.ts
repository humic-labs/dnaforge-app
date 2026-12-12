import {
  createMockTextResponse,
  createMockToolResponse,
  type MockLLM,
} from '../helpers/ai-test-helpers';
import {
  expectHiddenToolCard,
  expectReplyText,
  expectReplyWithoutText,
  expectToolCard,
  expectNonemptyToolResult,
  expectToolSummary,
  expectToolOutput,
  expectOpenTab,
} from './assertions';
import type { Page } from '@playwright/test';

interface ChatScenario {
  turns: Array<{
    userMessage: string;
    mockResponses: Parameters<MockLLM['setNextResponses']>[0];
    approveMutation?: string;
    skipExpandAfterTurn?: boolean;
  }>;
  verify?: (page: Page) => Promise<void>;
}

export const chatScenarios: Record<string, (documentId: string) => ChatScenario> = {
  'interleave-2-tools': (documentId) => ({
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
    verify: async (page) => {
      await expectReplyText(page, 'pUC19');
      await expectReplyText(page, '2686');
    },
  }),
  'ref-chip-at-tool-position': (documentId) => ({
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
    verify: async (page) => {
      await expectHiddenToolCard(page, 'create_reference');
      await expectReplyWithoutText(page, '[[ref:');
    },
  }),
  'hallucinated-ref-tokens': () => ({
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
    verify: async (page) => {
      await expectReplyWithoutText(page, '[[ref:');
    },
  }),
  'empty-response': () => ({
    turns: [
      {
        userMessage: 'Hello?',
        mockResponses: [createMockTextResponse('')],
      },
    ],
  }),
  'large-list-files': () => ({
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
    verify: async (page) => {
      await expectReplyText(page, '25 files');
      await expectReplyWithoutText(page, 'error');
    },
  }),
  'multi-turn-tool-chain': (documentId) => ({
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
    verify: async (page) => {
      await expectReplyText(page, 'pUC19');
    },
  }),
  'tool-list-files': () => ({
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
    verify: async (page) => {
      await expectToolCard(page, 'list_files');
      await expectToolSummary(page, 'list_files', 'items');
    },
  }),
  'tool-get-sequence': (documentId) => ({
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
    verify: async (page) => {
      await expectToolCard(page, 'get_sequence');
      await expectToolOutput(page, 'get_sequence', { documentId, length: 2686, exists: true });
    },
  }),
  'tool-find-features': (documentId) => ({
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
    verify: async (page) => {
      await expectToolCard(page, 'find_features');
      await expectToolSummary(page, 'find_features', 'Found');
      await expectToolSummary(page, 'find_features', 'features');
    },
  }),
  'tool-create-reference': (documentId) => ({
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
    verify: async (page) => {
      await expectHiddenToolCard(page, 'create_reference');
    },
  }),
  'tool-get-workspace': () => ({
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
    verify: async (page) => {
      await expectToolCard(page, 'get_workspace');
      await expectToolSummary(page, 'get_workspace', 'Project');
      await expectToolSummary(page, 'get_workspace', 'tab');
    },
  }),
  'tool-open-tab': (documentId) => ({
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
    verify: async (page) => {
      await expectToolCard(page, 'open_tab');
      await expectToolSummary(page, 'open_tab', 'Opened');
      await expectOpenTab(page, 'pUC19');
    },
  }),
  'tool-close-tab': (documentId) => ({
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
    verify: async (page) => {
      await expectToolCard(page, 'close_tab');
      await expectToolSummary(page, 'close_tab', 'Closed');
    },
  }),
  'tool-get-file-changes': () => ({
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
    verify: async (page) => {
      await expectToolCard(page, 'get_file_changes');
      await expectNonemptyToolResult(page, 'get_file_changes');
    },
  }),
};
