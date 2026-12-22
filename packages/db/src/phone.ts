// Phone rules of the CRM (08-crm criteria 33, 34, 45; AD-028). Pure, so the tests reach every case.

/**
 * Digits of a phone as stored, or null when it is not a valid phone (criterion 33):
 * - a leading `+` or `00` marks an international number: the digits after it, 8 to 15 of them;
 * - otherwise it is Brazilian: drop everything but digits and one leading `0` (trunk prefix),
 *   then 10 or 11 digits get `55` in front, and 12 or 13 digits that start with `55` stay.
 */
export function normalizePhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = raw.trim();
  if (!s) return null;
  // Letters mean it is not a phone at all ("ramal 12" or a name in the wrong column).
  if (/[a-z]/i.test(s)) return null;
  const intl = /^\+/.test(s) || /^00/.test(s.replace(/[^\d+]/g, ''));
  let digits = s.replace(/\D/g, '');
  if (intl) {
    if (s.startsWith('+')) {
      // "+55 (11) ..." keeps every digit
    } else {
      digits = digits.replace(/^00/, '');
    }
    return digits.length >= 8 && digits.length <= 15 ? digits : null;
  }
  if (digits.startsWith('0')) digits = digits.slice(1);
  if (digits.length === 10 || digits.length === 11) return `55${digits}`;
  if ((digits.length === 12 || digits.length === 13) && digits.startsWith('55')) return digits;
  return null;
}

/**
 * The phone and its Brazilian ninth-digit variant (criterion 34): `55` + area code + `9` + 8
 * digits also matches the form without the 9, and `55` + area code + 8 digits starting with 6-9
 * (a mobile) also matches the form with the 9. Landlines (2-5) have no variant.
 */
export function phoneVariants(phone: string): string[] {
  const m13 = /^55(\d{2})9(\d{8})$/.exec(phone);
  if (m13) return [phone, `55${m13[1]}${m13[2]}`];
  const m12 = /^55(\d{2})([6-9]\d{7})$/.exec(phone);
  if (m12) return [phone, `55${m12[1]}9${m12[2]}`];
  return [phone];
}

/**
 * One key for both Brazilian forms of a mobile number (60-contact-merge): equal keys are the same
 * number. A landline and the mobile that only shares its last 8 digits have different keys.
 */
export function phoneKey(phone: string): string {
  const m = /^(55\d{2})9?([6-9]\d{7})$/.exec(phone);
  return m ? `${m[1]}${m[2]}` : phone;
}

/** Digits of a phone-number JID (`<digits>@s.whatsapp.net`), else null. */
export function jidDigits(jid: string | null | undefined): string | null {
  const m = jid ? /^(\d+)@s\.whatsapp\.net$/.exec(jid) : null;
  return m ? (m[1] as string) : null;
}
