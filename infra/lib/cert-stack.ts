import { CfnOutput, Stack, type StackProps, aws_certificatemanager as acm } from 'aws-cdk-lib';
import type { Construct } from 'constructs';
import { type SiteConfig, siteHostNames } from './config.js';

export interface TldcostCertStackProps extends StackProps {
  readonly config: SiteConfig;
}

/**
 * Stack tldcost-cert (always us-east-1): ONLY the ACM certificate for CloudFront.
 * DNS validation without a hosted zone: the validation CNAMEs go into the tldcost.io zone (separate
 * domains account) via a PR in the zone repo. CloudFormation waits until the certificate is ISSUED.
 */
export class TldcostCertStack extends Stack {
  /** The only certificate: apex + www + alternate domains. */
  public readonly certificate: acm.Certificate;

  constructor(scope: Construct, id: string, props: TldcostCertStackProps) {
    super(scope, id, props);
    const hosts = siteHostNames(props.config);

    // The construct ID stays 'CertificateWithAlternates' (the former generation 2), so its logical ID
    // and the certificate the distribution uses do not change. Generation 1 (apex + www only, construct
    // ID 'Certificate') is gone. A later change of alternateDomainNames changes the names of this
    // certificate, so CloudFormation would replace the certificate in use: such a change needs the
    // blue/green order again (a second certificate next to this one, switch, then remove this one).
    this.certificate = new acm.Certificate(this, 'CertificateWithAlternates', {
      domainName: hosts.apex,
      subjectAlternativeNames: hosts.redirectHosts,
      validation: acm.CertificateValidation.fromDns(),
    });
    new CfnOutput(this, 'CertificateWithAlternatesArn', {
      value: this.certificate.certificateArn,
      // Description unchanged from generation 2, so the output does not change either.
      description:
        'Certificate incl. alternate domains: pass to the site stack as -c certificateArn=... once ISSUED',
    });
  }
}
