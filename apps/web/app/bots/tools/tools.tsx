'use client';

import type { Me } from '../../../lib/types';
import { BotArea, useBotCompany } from '../area';
import { AgencyTools } from './agency-tools';
import { CompanyAutofill } from './autofill';

/**
 * "Default tools" of the AI agents (95-ux-review criterion 9): whether the AI saves what it learns
 * about a contact, by company, and for masters which default tools the agency offers.
 */
export function DefaultTools({ me }: { me: Me }) {
  const company = useBotCompany(me);
  return (
    <BotArea me={me} page="tools" company={company}>
      {company.id && <CompanyAutofill companyId={company.id} />}
      {me.isMaster && <AgencyTools />}
    </BotArea>
  );
}
