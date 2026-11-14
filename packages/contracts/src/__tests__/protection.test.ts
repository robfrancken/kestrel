import { describe, expect, it } from 'vitest';

import {
  ApprovalRequestSchema,
  DEFAULT_SAFETY_LADDER,
  EffectiveSafetyPolicySchema,
  EnvironmentTagSchema,
  PreviewRegistrationSchema,
  PreviewRequiredDataSchema,
  ProjectFileSchema,
  ProjectSafetySchema,
  RISK_CLASSES,
  RUNGS,
  SafetyFloorSchema,
  SafetyLadderSchema,
  effectivePolicy,
  isProtected,
  mergeFloors,
  rungRank,
  stricterRung,
  type EnvironmentTag,
  type Rung,
  type SafetyFloor,
  type SafetyLadder,
} from '../index';

// Suite principles and shell design §4: risk classes, rungs, the personal ladder and the project file's team floor.

const ladder = (): SafetyLadder => structuredClone(DEFAULT_SAFETY_LADDER);

describe('rungs (§4.1)', () => {
  it('lists the classes and the rungs from lightest to strictest', () => {
    expect(RISK_CLASSES).toEqual(['write', 'destructive', 'execute', 'deploy', 'provision']);
    expect(RUNGS).toEqual(['allow', 'confirm', 'preview', 'typed', 'block']);
    RUNGS.forEach((rung, index) => expect(rungRank(rung)).toBe(index));
  });

  it('stricterRung is commutative and returns the higher rank', () => {
    for (const a of RUNGS)
      for (const b of RUNGS) {
        expect(stricterRung(a, b)).toBe(stricterRung(b, a));
        expect(rungRank(stricterRung(a, b))).toBe(Math.max(rungRank(a), rungRank(b)));
      }
  });
});

describe('the default ladder (§4.2, amendment §11)', () => {
  it('is the spec table', () => {
    const relaxed = {
      write: 'allow',
      destructive: 'confirm',
      execute: 'allow',
      deploy: 'allow',
      provision: 'confirm',
      readOnlyByDefault: false,
    };
    expect(DEFAULT_SAFETY_LADDER).toEqual({
      local: relaxed,
      development: relaxed,
      testing: relaxed,
      staging: {
        write: 'confirm',
        destructive: 'typed',
        execute: 'confirm',
        deploy: 'confirm',
        provision: 'confirm',
        readOnlyByDefault: false,
      },
      production: {
        write: 'preview',
        destructive: 'typed',
        execute: 'confirm',
        deploy: 'typed',
        provision: 'typed',
        readOnlyByDefault: true,
      },
    });
  });

  it('is frozen, down to each policy', () => {
    expect(Object.isFrozen(DEFAULT_SAFETY_LADDER)).toBe(true);
    for (const tag of EnvironmentTagSchema.options)
      expect(Object.isFrozen(DEFAULT_SAFETY_LADDER[tag])).toBe(true);
  });

  it('parses with the ladder schema, which needs every tag and every class and only rung values', () => {
    expect(SafetyLadderSchema.parse(ladder())).toEqual(DEFAULT_SAFETY_LADDER);
    const missingTag: Partial<SafetyLadder> = ladder();
    delete missingTag.testing;
    expect(SafetyLadderSchema.safeParse(missingTag).success).toBe(false);
    const missingClass = ladder() as unknown as Record<string, Record<string, unknown>>;
    delete missingClass.staging?.deploy;
    expect(SafetyLadderSchema.safeParse(missingClass).success).toBe(false);
    expect(
      SafetyLadderSchema.safeParse({
        ...ladder(),
        production: { ...ladder().production, write: 'sometimes' },
      }).success,
    ).toBe(false);
    expect(SafetyLadderSchema.safeParse({ ...ladder(), prod: ladder().production }).success).toBe(false);
  });
});

describe('team floors (§4.3)', () => {
  const example = {
    version: 1,
    name: 'shop',
    environments: [
      { key: 'local', name: 'Local', tag: 'local' },
      { key: 'production', name: 'Production', tag: 'production' },
    ],
    safety: { production: { execute: 'preview', write: 'typed' } },
  };
  const issues = (value: unknown) =>
    ProjectFileSchema.safeParse(value).error?.issues.map(({ code, path }) => ({ code, path })) ?? [];

  it("parses the spec's example through the project file schema", () => {
    expect(ProjectFileSchema.parse(example)).toEqual(example);
  });

  it('parses a file without safety as before', () => {
    const rest: Partial<typeof example> = { ...example };
    delete rest.safety;
    expect(ProjectFileSchema.parse(rest)).toEqual(rest);
  });

  it('rejects a value that is not a rung, naming its path', () => {
    expect(issues({ ...example, safety: { production: { execute: 'sometimes' } } })).toEqual([
      { code: 'invalid_value', path: ['safety', 'production', 'execute'] },
    ]);
  });

  // zod reports an unknown key on the object that holds it and names the key in `keys`, so the core's message
  // reads `safety.production: Unrecognized key: "yolo"`.
  it('rejects an unknown class key', () => {
    const result = ProjectFileSchema.safeParse({ ...example, safety: { production: { yolo: 'block' } } });
    expect(result.error?.issues).toEqual([
      expect.objectContaining({ code: 'unrecognized_keys', path: ['safety', 'production'], keys: ['yolo'] }),
    ]);
  });

  it('rejects a key that is not an environment key, and a flag on a floor', () => {
    expect(issues({ ...example, safety: { Prod: { execute: 'block' } } })).toEqual([
      { code: 'invalid_key', path: ['safety', 'Prod'] },
    ]);
    expect(ProjectSafetySchema.safeParse({ production: { readOnlyByDefault: true } }).success).toBe(false);
    expect(SafetyFloorSchema.parse({})).toEqual({});
  });

  it('mergeFloors takes the strictest rung class by class', () => {
    expect(mergeFloors([{ write: 'confirm' }, { write: 'typed', deploy: 'block' }])).toEqual({
      write: 'typed',
      deploy: 'block',
    });
    expect(mergeFloors([{ write: 'typed' }, { write: 'confirm' }])).toEqual({ write: 'typed' });
    expect(mergeFloors([])).toEqual({});
  });
});

describe('effectivePolicy: rungs never loosen (§4.3)', () => {
  const floorValues: (Rung | undefined)[] = [undefined, ...RUNGS];
  const team = { projectName: 'shop', environmentKey: 'production' };

  it('takes the stricter of floor and personal rung, and says where each came from', () => {
    for (const tag of EnvironmentTagSchema.options)
      for (const riskClass of RISK_CLASSES)
        for (const personalRung of RUNGS)
          for (const floorRung of floorValues) {
            const personal = ladder();
            personal[tag][riskClass] = personalRung;
            const floor: SafetyFloor = floorRung === undefined ? {} : { [riskClass]: floorRung };
            const policy = effectivePolicy({
              tag,
              environment: null,
              personal,
              floor: { rungs: floor, ...team },
            });
            const label = `${tag} ${riskClass} personal=${personalRung} floor=${floorRung ?? 'none'}`;
            expect(policy.rungs[riskClass], label).toBe(
              floorRung === undefined ? personalRung : stricterRung(personalRung, floorRung),
            );
            const teamWins = floorRung !== undefined && rungRank(floorRung) > rungRank(personalRung);
            const changed = personalRung !== DEFAULT_SAFETY_LADDER[tag][riskClass];
            expect(policy.sources[riskClass], label).toBe(
              teamWins ? 'team' : changed ? 'personal' : 'default',
            );
            expect(policy.team, label).toEqual(team);
            expect(policy.protected, label).toBe(rungRank(policy.rungs.execute) > rungRank('allow'));
            expect(EffectiveSafetyPolicySchema.safeParse(policy).success, label).toBe(true);
          }
  });

  it('without a floor, reports no team and the personal flags', () => {
    const personal = ladder();
    personal.staging.readOnlyByDefault = true;
    const environment = { projectId: 'p1', key: 'staging', name: 'Staging' };
    const policy = effectivePolicy({ tag: 'staging', environment, personal, floor: null });
    expect(policy).toEqual({
      tag: 'staging',
      environment,
      rungs: {
        write: 'confirm',
        destructive: 'typed',
        execute: 'confirm',
        deploy: 'confirm',
        provision: 'confirm',
      },
      sources: {
        write: 'default',
        destructive: 'default',
        execute: 'default',
        deploy: 'default',
        provision: 'default',
      },
      flags: { readOnlyByDefault: true },
      team: null,
      protected: true,
    });
  });

  it('protects staging and production by default, and a local environment whose floor confirms execute', () => {
    const protectedTags = EnvironmentTagSchema.options.filter(
      (tag: EnvironmentTag) =>
        effectivePolicy({ tag, environment: null, personal: ladder(), floor: null }).protected,
    );
    expect(protectedTags).toEqual(['staging', 'production']);
    const floor = { rungs: { execute: 'confirm' as const }, projectName: 'shop', environmentKey: 'local' };
    expect(effectivePolicy({ tag: 'local', environment: null, personal: ladder(), floor }).protected).toBe(
      true,
    );
  });

  it('isProtected is execute above allow', () => {
    for (const rung of RUNGS)
      expect(isProtected({ rungs: { ...DEFAULT_SAFETY_LADDER.local, execute: rung } })).toBe(
        rung !== 'allow',
      );
  });
});

describe('approval and preview requests (§4.4)', () => {
  const hash = 'a'.repeat(64);
  const request = {
    applet: 'code',
    riskClass: 'execute',
    target: 'shop-prod',
    context: { projectId: 'p1', environmentKey: 'production' },
    previewHash: hash,
    summary: 'UPDATE orders …\n(3 rows)',
    link: 'scheme://code/newScratchpad',
  };

  it('parses a request with a Project context or a bare tag', () => {
    expect(ApprovalRequestSchema.parse(request)).toEqual(request);
    const bare = { ...request, context: { tag: 'production', name: 'shop-prod' } };
    expect(ApprovalRequestSchema.parse(bare)).toEqual(bare);
    const minimal: Partial<typeof request> = { ...request };
    delete minimal.previewHash;
    delete minimal.link;
    expect(ApprovalRequestSchema.safeParse(minimal).success).toBe(true);
    // Review of #147: one more floor, a rung.
    expect(ApprovalRequestSchema.safeParse({ ...request, atLeast: 'typed' }).success).toBe(true);
    expect(ApprovalRequestSchema.safeParse({ ...request, atLeast: 'strict' }).success).toBe(false);
  });

  it('bounds the summary and link and checks the hash and applet', () => {
    const fails = (patch: Record<string, unknown>) =>
      expect(ApprovalRequestSchema.safeParse({ ...request, ...patch }).success, JSON.stringify(patch)).toBe(
        false,
      );
    fails({ summary: '' });
    fails({ summary: 'x'.repeat(4001) });
    fails({ link: 'x'.repeat(2049) });
    fails({ previewHash: 'A'.repeat(64) });
    fails({ previewHash: 'a'.repeat(63) });
    fails({ applet: 'Code' });
    fails({ riskClass: 'delete' });
    fails({ context: { tag: 'prod', name: 'x' } });
    expect(ApprovalRequestSchema.safeParse({ ...request, summary: 'x'.repeat(4000) }).success).toBe(true);
  });

  it('parses a preview registration and PREVIEW_REQUIRED data', () => {
    const preview = {
      applet: 'database',
      riskClass: 'write',
      target: 'shop-prod',
      payloadHash: hash,
      summary: 's',
    };
    expect(PreviewRegistrationSchema.parse(preview)).toEqual(preview);
    expect(PreviewRegistrationSchema.safeParse({ ...preview, payloadHash: 'nope' }).success).toBe(false);
    const data = { riskClass: 'write', target: 'shop-prod', reason: 'expired' };
    expect(PreviewRequiredDataSchema.parse(data)).toEqual(data);
    expect(PreviewRequiredDataSchema.safeParse({ ...data, reason: 'stale' }).success).toBe(false);
  });
});
