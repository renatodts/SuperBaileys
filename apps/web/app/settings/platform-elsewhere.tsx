'use client';

import { useT } from '../i18n';
import { Icon } from '../visual';
import { useSettings } from './parts';

/**
 * Platform on a workspace's domain (123-settings-order criterion 8, AD-144): why it is not here, and the
 * way to the address where it is.
 */
export function PlatformElsewhere() {
  const tr = useT();
  const { me } = useSettings();
  const address = me.platform?.address;
  return (
    <section className="ui-card elsewhere" aria-labelledby="elsewhere">
      <span className="empty-icon">
        <Icon name="lock" size={24} />
      </span>
      <h2 id="elsewhere">{tr('settings.platformElsewhere')}</h2>
      <p>{tr('settings.platformElsewhereWhy')}</p>
      {address ? (
        <>
          <p className="elsewhere-address">
            <span className="muted">{tr('settings.authorizedAddress')}</span>
            <strong>{new URL(address).host}</strong>
          </p>
          <a
            className="button primary"
            href={`${address}/settings/platform`}
            target="_blank"
            rel="noopener noreferrer"
          >
            {tr('settings.openInANewTab')}
            <Icon name="out" size={16} />
          </a>
          <p className="muted">{tr('settings.mayAskToSignIn')}</p>
        </>
      ) : (
        <p className="muted">{tr('settings.platformAddressUnknown')}</p>
      )}
    </section>
  );
}
