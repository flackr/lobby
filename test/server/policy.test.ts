import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';

import { initializeDatabase } from '../../src/server/db.ts';
import {
  normalizePolicyBaseUrl,
  runPolicyCommand,
  type PolicyIO,
} from '../../src/server/policy.ts';
import { MockClock } from '../mock/clock.ts';
import { MockDB } from '../mock/db.ts';

function createCaptureIO(): {
  io: PolicyIO;
  logs: string[];
  errors: string[];
} {
  const logs: string[] = [];
  const errors: string[] = [];
  return {
    io: {
      log: (msg) => logs.push(msg),
      error: (msg) => errors.push(msg),
    },
    logs,
    errors,
  };
}

describe('base_url policy CLI helper', () => {
  const clock = new MockClock({ autoAdvance: true });
  const db = new MockDB({
    clock,
    setup: async (mockDb) => {
      await initializeDatabase(mockDb);
    },
  });

  beforeAll(async () => {
    await db.initialized;
  }, 15_000);

  afterAll(async () => {
    await db.close();
  });

  test('normalizePolicyBaseUrl normalizes trailing slashes and rejects non-http URLs', () => {
    expect(normalizePolicyBaseUrl('https://chat.example.com/')).toBe(
      'https://chat.example.com'
    );
    expect(normalizePolicyBaseUrl('https://chat.example.com')).toBe(
      'https://chat.example.com'
    );
    expect(normalizePolicyBaseUrl('https://games.example.com/chat/')).toBe(
      'https://games.example.com/chat'
    );
    expect(normalizePolicyBaseUrl('http://localhost:8080/app/')).toBe(
      'http://localhost:8080/app'
    );
    expect(normalizePolicyBaseUrl('ftp://example.com')).toBeNull();
    expect(normalizePolicyBaseUrl('not-a-url')).toBeNull();
  });

  test('list, set, get, update, and remove policies end-to-end', async () => {
    // Empty list shows default approval level.
    const emptyList = createCaptureIO();
    expect(
      await runPolicyCommand(db, ['list'], {
        defaultApproval: 'p2p_only',
        io: emptyList.io,
      })
    ).toBe(0);
    expect(emptyList.logs).toEqual([
      'Default approval level: p2p_only',
      'Default TURN policy: data,audio',
      'No explicit base_url policies configured.',
    ]);
    expect(emptyList.errors).toEqual([]);

    // Getting an unconfigured URL reports default.
    const defaultGet = createCaptureIO();
    expect(
      await runPolicyCommand(db, ['get', 'https://chat.example.com/'], {
        defaultApproval: 'p2p_only',
        io: defaultGet.io,
      })
    ).toBe(0);
    expect(defaultGet.logs).toEqual([
      'https://chat.example.com: p2p_only [default] turn=data,audio [default]',
    ]);

    // Setting a policy normalizes trailing slash and saves notes.
    const setRes = createCaptureIO();
    expect(
      await runPolicyCommand(
        db,
        [
          'set',
          'https://chat.example.com/',
          'persisted',
          'Official',
          'chat',
          'demo',
        ],
        { defaultApproval: 'p2p_only', io: setRes.io }
      )
    ).toBe(0);
    expect(setRes.logs).toEqual([
      'Set policy for https://chat.example.com -> persisted',
    ]);

    // Getting the URL now reports explicit policy with notes.
    const explicitGet = createCaptureIO();
    expect(
      await runPolicyCommand(db, ['get', 'https://chat.example.com'], {
        defaultApproval: 'p2p_only',
        io: explicitGet.io,
      })
    ).toBe(0);
    expect(explicitGet.logs).toEqual([
      'https://chat.example.com: persisted [explicit] turn=data,audio [default] (Official chat demo)',
    ]);

    // Setting a second policy and updating the first works.
    const setSecond = createCaptureIO();
    expect(
      await runPolicyCommand(
        db,
        ['set', 'https://games.example.com/chess/', 'denied'],
        { defaultApproval: 'p2p_only', io: setSecond.io }
      )
    ).toBe(0);

    const updateFirst = createCaptureIO();
    expect(
      await runPolicyCommand(
        db,
        ['set', 'https://chat.example.com', 'relayed', 'Allow', 'relay'],
        { defaultApproval: 'denied', io: updateFirst.io }
      )
    ).toBe(0);

    // Listing outputs policies sorted alphabetically.
    const populatedList = createCaptureIO();
    expect(
      await runPolicyCommand(db, ['list'], {
        defaultApproval: 'denied',
        io: populatedList.io,
      })
    ).toBe(0);
    expect(populatedList.logs).toEqual([
      'Default approval level: denied',
      'Default TURN policy: data,audio',
      'https://chat.example.com\trelayed\tturn=data,audio[default]  # Allow relay',
      'https://games.example.com/chess\tdenied\tturn=data,audio[default]',
    ]);

    // Removing an explicit policy succeeds and reverts `get` to default.
    const removeRes = createCaptureIO();
    expect(
      await runPolicyCommand(db, ['remove', 'https://chat.example.com/'], {
        defaultApproval: 'denied',
        io: removeRes.io,
      })
    ).toBe(0);
    expect(removeRes.logs).toEqual([
      'Removed explicit policy for https://chat.example.com (now uses default: denied)',
    ]);

    const afterRemoveGet = createCaptureIO();
    expect(
      await runPolicyCommand(db, ['get', 'https://chat.example.com'], {
        defaultApproval: 'denied',
        io: afterRemoveGet.io,
      })
    ).toBe(0);
    expect(afterRemoveGet.logs).toEqual([
      'https://chat.example.com: denied [default] turn=data,audio [default]',
    ]);

    // Removing a non-existent policy returns exit code 1.
    const removeMissing = createCaptureIO();
    expect(
      await runPolicyCommand(db, ['remove', 'https://chat.example.com'], {
        defaultApproval: 'denied',
        io: removeMissing.io,
      })
    ).toBe(1);
    expect(removeMissing.errors).toEqual([
      'No explicit policy found for https://chat.example.com',
    ]);
  });

  test('validates arguments, URLs, approval levels, and help/unknown commands', async () => {
    const helpRes = createCaptureIO();
    expect(await runPolicyCommand(db, ['help'], { io: helpRes.io })).toBe(0);
    expect(helpRes.logs[0]).toContain('Usage:');

    const emptyArgs = createCaptureIO();
    expect(await runPolicyCommand(db, [], { io: emptyArgs.io })).toBe(1);

    const badLevel = createCaptureIO();
    expect(
      await runPolicyCommand(
        db,
        ['set', 'https://chat.example.com', 'unlimited'],
        { io: badLevel.io }
      )
    ).toBe(1);
    expect(badLevel.errors[0]).toContain('Invalid approval level');

    const badUrl = createCaptureIO();
    expect(
      await runPolicyCommand(db, ['set', 'ftp://chat.example.com', 'persisted'], {
        io: badUrl.io,
      })
    ).toBe(1);
    expect(badUrl.errors[0]).toContain('Invalid base_url');

    const unknownCmd = createCaptureIO();
    expect(
      await runPolicyCommand(db, ['frobnicate'], { io: unknownCmd.io })
    ).toBe(1);
    expect(unknownCmd.errors[0]).toContain('Unknown command: frobnicate');
  });
});
