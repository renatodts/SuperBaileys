'use client';

import { PlatformCurrency } from './currency';
import { OperationMode } from './mode';
import { PlatformPoweredBy } from './powered-by';

/** Platform › Installation (136-installation-tab): what is chosen once for all of it, a block for each. */
export function Installation() {
  return (
    <div className="ui-card installation">
      <div>
        <OperationMode />
      </div>
      <div>
        <PlatformCurrency />
      </div>
      <div>
        <PlatformPoweredBy />
      </div>
    </div>
  );
}
