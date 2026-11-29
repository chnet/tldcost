import { Match } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { createApp } from '../lib/app.js';
import { CDK_JSON_CONTEXT, synthCert } from './helpers.js';

type Resources = Record<string, { Type: string; Properties?: Record<string, unknown> }>;

/**
 * Logical IDs as deployed. A changed ID makes CloudFormation replace the certificate in use.
 * Generation 1 (GEN1_ID, apex + www only) is removed (#26 phase 3); generation 2 is the only one.
 */
const GEN1_ID = 'Certificate4E7ABB08';
const GEN2_ID = 'CertificateWithAlternatesADEEF19C';

/** Generation 2 exactly as deployed before generation 1 was removed: it must not change. */
const GEN2_AS_DEPLOYED = {
  Type: 'AWS::CertificateManager::Certificate',
  Properties: {
    DomainName: 'tldcost.io',
    SubjectAlternativeNames: ['www.tldcost.io', 'tldcost.de', 'www.tldcost.de'],
    Tags: [
      { Key: 'app', Value: 'tldcost' },
      { Key: 'Name', Value: 'tldcost-cert/CertificateWithAlternates' },
      { Key: 'Project', Value: 'CHnet' },
    ],
    ValidationMethod: 'DNS',
  },
};

describe('stack tldcost-cert', () => {
  const { template, stack } = synthCert();
  const json = JSON.stringify(template.toJSON());
  const resources = template.toJSON().Resources as Resources;

  it('is named tldcost-cert, lives in us-east-1, termination protection on, account-neutral', () => {
    expect(stack.stackName).toBe('tldcost-cert');
    expect(stack.region).toBe('us-east-1');
    expect(stack.terminationProtection).toBe(true);
    expect(json).not.toMatch(/\d{12}/);
  });

  it('uses the tldcost bootstrap qualifier', () => {
    const assembly = createApp({ context: CDK_JSON_CONTEXT }).app.synth();
    expect(assembly.getStackArtifact('tldcost-cert').assumeRoleArn).toContain(
      'cdk-tldcost-deploy-role-',
    );
  });

  it('contains ONLY one ACM certificate', () => {
    const types = Object.values(resources)
      .map((r) => r.Type)
      .filter((t) => t !== 'AWS::CDK::Metadata');
    expect(types).toEqual(['AWS::CertificateManager::Certificate']);
  });

  it('generation 2 is unchanged: same logical ID, apex + www + alternate domains, DNS validation', () => {
    expect(resources[GEN2_ID]).toEqual(GEN2_AS_DEPLOYED);
    expect(resources[GEN2_ID]?.Properties).not.toHaveProperty('DomainValidationOptions');
  });

  it('generation 1 and its output are gone', () => {
    expect(resources[GEN1_ID]).toBeUndefined();
    expect(Object.keys(template.findOutputs('*'))).toEqual(['CertificateWithAlternatesArn']);
    template.hasOutput('CertificateWithAlternatesArn', { Value: { Ref: GEN2_ID } });
  });

  it('tags with Project=CHnet and app=tldcost', () => {
    for (const tag of [
      { Key: 'Project', Value: 'CHnet' },
      { Key: 'app', Value: 'tldcost' },
    ]) {
      template.resourcePropertiesCountIs(
        'AWS::CertificateManager::Certificate',
        { Tags: Match.arrayWith([tag]) },
        1,
      );
    }
  });

  it('the certificate follows alternateDomainNames under the same logical ID (needs blue/green)', () => {
    const one = synthCert({ alternateDomainNames: ['tldcost.de'] }).template;
    one.resourceCountIs('AWS::CertificateManager::Certificate', 1);
    expect(
      (one.toJSON().Resources as Resources)[GEN2_ID]?.Properties?.SubjectAlternativeNames,
    ).toEqual(['www.tldcost.io', 'tldcost.de']);
  });

  it('without alternate domains: one certificate for apex + www, same output', () => {
    const none = synthCert({ alternateDomainNames: [] }).template;
    none.resourceCountIs('AWS::CertificateManager::Certificate', 1);
    expect((none.toJSON().Resources as Resources)[GEN2_ID]?.Properties).toMatchObject({
      DomainName: 'tldcost.io',
      SubjectAlternativeNames: ['www.tldcost.io'],
    });
    expect(Object.keys(none.findOutputs('*'))).toEqual(['CertificateWithAlternatesArn']);
  });

  it('stays in us-east-1 regardless of siteRegion', () => {
    expect(synthCert({ siteRegion: 'eu-central-1' }).stack.region).toBe('us-east-1');
  });
});

describe('app without certificateArn (first deploy step)', () => {
  it('synthesizes only tldcost-cert', () => {
    const { app, siteStack } = createApp({ context: CDK_JSON_CONTEXT });
    expect(siteStack).toBeUndefined();
    expect(app.synth().stacks.map((s) => s.stackName)).toEqual(['tldcost-cert']);
  });
});
