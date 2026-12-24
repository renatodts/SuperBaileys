import type { StoreProduct } from '@superbaileys/store';
import { SHOP } from './data.js';

// The products of the demo store and their photos, drawn here: no picture of anybody else's is used.

/** A soft light on a wall and a table: the same studio for every product. */
const studio = (
  wall: string,
  table: string,
  item: string,
) => `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="480" viewBox="0 0 480 480">
<defs>
<radialGradient id="l" cx=".32" cy=".22" r=".95"><stop offset="0" stop-color="#fff" stop-opacity=".75"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>
<linearGradient id="t" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity=".1"/><stop offset=".25" stop-color="#000" stop-opacity="0"/></linearGradient>
<linearGradient id="s" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#fff" stop-opacity=".35"/><stop offset=".35" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".28"/></linearGradient>
<filter id="b" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="11"/></filter>
</defs>
<rect width="480" height="480" fill="${wall}"/><rect y="340" width="480" height="140" fill="${table}"/><rect y="340" width="480" height="140" fill="url(#t)"/>
<ellipse cx="258" cy="392" rx="128" ry="17" fill="#1f1409" opacity=".34" filter="url(#b)"/>${item}<rect width="480" height="480" fill="url(#l)" opacity=".55"/></svg>`;

/** A shape in its color, and the same shape with the light from the left. */
const solid = (d: string, color: string) =>
  `<path d="${d}" fill="${color}"/><path d="${d}" fill="url(#s)"/>`;

const PHOTOS: Record<string, string> = {
  lamp: studio(
    '#e9dfd0',
    '#c7a683',
    `<ellipse cx="240" cy="230" rx="190" ry="150" fill="#ffd98a" opacity=".38" filter="url(#b)"/>${solid('M225 236h30l8 132h-46z', '#7a4a2b')}${solid('M178 366h124q8 0 8 9v11q0 6-8 6H178q-8 0-8-6v-11q0-9 8-9z', '#68401f')}${solid('M176 92h128l44 150H132z', '#fbf0da')}`,
  ),
  throw: studio(
    '#dfe3dc',
    '#b99b78',
    `${solid('M104 214q0-22 24-22h226q26 0 26 24v28q0 20-24 20H128q-24 0-24-22z', '#e6d8c1')}${solid('M98 268q0-20 24-20h238q26 0 26 24v26q0 20-24 20H122q-24 0-24-22z', '#d9c7ab')}${solid('M92 324q0-20 24-20h250q26 0 26 24v38q0 22-24 22H116q-24 0-24-22z', '#cdb793')}<path d="M118 216h244M112 272h256M108 330h268M108 350h268" stroke="#a98f68" stroke-width="4" stroke-dasharray="3 9" opacity=".7"/>${Array.from({ length: 14 }, (_, i) => `<path d="M${112 + i * 20} 386v20" stroke="#bda37b" stroke-width="5" stroke-linecap="round"/>`).join('')}`,
  ),
  candle: studio(
    '#e6d6cc',
    '#a67c5b',
    `<ellipse cx="240" cy="150" rx="90" ry="80" fill="#ffc46b" opacity=".6" filter="url(#b)"/><path d="M240 112q26 34 0 58-26-24 0-58z" fill="#f59e0b"/><path d="M240 134q12 18 0 32-12-14 0-32z" fill="#fff3c4"/><path d="M240 166v30" stroke="#3b2a1d" stroke-width="5"/><ellipse cx="240" cy="204" rx="86" ry="17" fill="#fdf6e6"/>${solid('M154 204v164q0 24 86 24t86-24V204q0 17-86 17t-86-17z', '#b4694a')}<rect x="192" y="270" width="96" height="66" rx="4" fill="#fbf3e4"/><path d="M214 292h52M222 308h36" stroke="#7a4a2b" stroke-width="5" stroke-linecap="round"/>`,
  ),
  mug: studio(
    '#d6dfe0',
    '#c9b094',
    `<path d="M322 236q74-8 70 52-4 56-84 56" fill="none" stroke="#4f7a7a" stroke-width="24"/>${solid('M136 194v150q0 48 48 48h96q48 0 48-48V194z', '#5f8d8c')}<path d="M136 194v44q46 20 96 4t96 6v-54z" fill="#e8ecdf"/><ellipse cx="232" cy="194" rx="96" ry="19" fill="#eef1e6"/><ellipse cx="232" cy="197" rx="80" ry="13" fill="#5a3a26"/>`,
  ),
  vase: studio(
    '#ead9d0',
    '#b98f70',
    `<path d="M238 190q-16-70-66-104M242 190q4-80 28-132M246 190q24-56 78-78" stroke="#6b7f55" stroke-width="6" fill="none" stroke-linecap="round"/>${[
      [172, 86],
      [150, 116],
      [270, 58],
      [252, 92],
      [324, 112],
      [294, 132],
      [204, 122],
    ]
      .map(
        ([x, y]) =>
          `<ellipse cx="${x}" cy="${y}" rx="21" ry="12" transform="rotate(-38 ${x} ${y})" fill="#8aa06e"/>`,
      )
      .join(
        '',
      )}${solid('M208 184h64q2 34 30 64 34 38 20 90-12 54-46 54h-72q-34 0-46-54-14-52 20-90 28-30 30-64z', '#c97b5a')}`,
  ),
  cushion: studio(
    '#dde1e6',
    '#c0a283',
    `${solid('M112 152q128 28 256 0 16-2 14 14-26 104 0 208 2 16-14 14-128-26-256 0-16 2-14-14 26-104 0-208-2-16 14-14z', '#c8963e')}<path d="M150 192l180 156M330 192L150 348M240 176v190M136 270h208" stroke="#a97a2b" stroke-width="4" opacity=".6"/>`,
  ),
  planter: studio(
    '#d9e2d5',
    '#b7936f',
    `${[-62, -34, 0, 34, 62].map((a) => `<path d="M240 262Q206 158 240 74q34 84 0 188z" transform="rotate(${a} 240 262)" fill="${a % 4 ? '#4e7d4f' : '#649a62'}"/>`).join('')}${solid('M158 254h164l-20 122q-3 16-20 16h-84q-17 0-20-16z', '#efe7da')}${solid('M150 240h180q8 0 8 8v18q0 6-8 6H150q-8 0-8-6v-18q0-8 8-8z', '#e3d8c6')}`,
  ),
  board: studio(
    '#e4e0d8',
    '#a98868',
    `${solid('M170 120q0-22 22-22h30v-32q0-14 18-14t18 14v32h30q22 0 22 22v250q0 22-22 22h-96q-22 0-22-22z', '#a8693b')}<circle cx="240" cy="76" r="8" fill="#e4e0d8"/><path d="M196 124q8 120-4 244M230 116q-10 130 6 260M268 120q10 120 0 250" stroke="#8a5029" stroke-width="4" fill="none" opacity=".55"/>`,
  ),
};

const product = (
  n: number,
  photo: string,
  name: string,
  variant: string,
  priceCents: number,
  available: number | null,
  description: string,
): StoreProduct => ({
  variantId: `${String(n).repeat(8)}-0000-4000-8000-000000000000`,
  name,
  variant,
  priceCents,
  status: available === 0 ? 'sold_out' : 'open',
  available,
  description,
  imageUrl: `${SHOP}/photos/${photo}.svg`,
  productUrl: `${SHOP}/p/${photo}`,
});

export const PRODUCTS: StoreProduct[] = [
  product(1, 'lamp', 'Walnut table lamp', 'Linen shade', 89_000, 14, 'Solid walnut, warm light.'),
  product(2, 'throw', 'Wool throw', 'Oatmeal', 24_900, 22, 'Soft wool for the sofa.'),
  product(3, 'candle', 'Soy candle', 'Cedar and fig', 8_900, 60, 'Burns for 45 hours.'),
  product(4, 'mug', 'Stoneware mug', 'Sea green', 5_800, 120, 'Dishwasher safe.'),
  product(5, 'vase', 'Terracotta vase', 'Large', 16_900, 6, 'Made by hand.'),
  product(6, 'cushion', 'Linen cushion', 'Mustard', 14_400, 0, 'Cover in washed linen.'),
  product(7, 'planter', 'Ceramic planter', 'Medium', 12_900, 9, 'With a saucer.'),
  product(8, 'board', 'Oak serving board', '40 cm', 11_900, 31, 'Oiled oak.'),
];

/** The photo at an address of the store. */
export const photoAt = (url: string) => PHOTOS[/([a-z]+)\.svg$/.exec(url)?.[1] ?? ''];
