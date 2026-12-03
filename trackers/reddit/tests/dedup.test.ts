// Which pairs of posts are one listing. The cases are real pairs from the
// production posts table (October 2026), with the authors changed.

import {describe, expect, it} from 'vitest';
import {isSameListing, listingWords, type ListingText} from '../src/dedup.ts';

const AT = new Date('2026-10-20T12:00:00Z');

function listing(overrides: Partial<ListingText>): ListingText {
  return {subreddit: 'homelabsales', author: 'seller', title: '', selftext: '', postedAt: AT, ...overrides};
}

const LONG_BODY = 'Selling a large lot of server memory pulled from decommissioned Dell R740s, '
  + 'all tested in a working system for 24 hours. Shipping from Pennsylvania, local pickup okay.';

describe('listingWords', () => {
  it('drops location tags and the wanted half of a swap title', () => {
    expect([...listingWords('[USA-NY] [H] 16 x 64GB DDR4 ECC RAM [W] Paypal G&S')])
      .toEqual(['16', 'x', '64gb', 'ddr4', 'ecc', 'ram']);
  });

  it('keeps text written after [H] in an unusual position', () => {
    expect(listingWords('[SG] Crucial P3 Plus 4Tb m.2 NVME SSD [H] £300').has('crucial')).toBe(true);
  });
});

describe('isSameListing', () => {
  const BOILERPLATE = 'Shipping from Texas via UPS Ground, PayPal G&S only, no trades. Timestamps in the album. '
    + 'Comment here before sending a PM. Local pickup welcome in the Austin area. Prices include shipping '
    + 'to the lower 48, all items tested and pulled from working servers.';

  it('keeps a RAM lot and an SSD lot apart across subreddits despite a template body', () => {
    expect(isSameListing(
      listing({title: '[FS][US-TX] 8x 32GB DDR4 RDIMM', selftext: `${BOILERPLATE} 8x 32GB DDR4 RDIMM $400`}),
      listing({subreddit: 'hardwareswap', title: '[USA-TX] [H] Samsung PM893 3.84TB SSDs [W] PayPal',
               selftext: `${BOILERPLATE} Samsung PM893 3.84TB $300`}),
    )).toBe(false);
  });

  it('keeps two lots apart when their titles share no size or model number', () => {
    expect(isSameListing(
      listing({title: '[FS][US-TX] Dell R640 barebones', selftext: `${BOILERPLATE} R640`}),
      listing({subreddit: 'hardwareswap', title: '[USA-TX] [H] Supermicro X11DPi boards [W] PayPal',
               selftext: `${BOILERPLATE} X11DPi`}),
    )).toBe(false);
  });

  it('still pairs a retitled cross-post whose titles share a size', () => {
    expect(isSameListing(
      listing({title: '[FS][US-NY] 16 x 64GB DDR4', selftext: LONG_BODY}),
      listing({subreddit: 'hardwareswap', title: '[USA-NY] [H] 64GB DDR4 x16 ECC [W] PayPal', selftext: LONG_BODY}),
    )).toBe(true);
  });

  it('pairs a cross-post between the sale and the swap subreddit', () => {
    expect(isSameListing(
      listing({title: '[FS] [USA-NY] 16 x 64GB DDR4 ECC RAM - Paypal G&S'}),
      listing({subreddit: 'hardwareswap', title: '[USA-NY] [H] 16 x 64GB DDR4 ECC RAM [W] Paypal G&S'}),
    )).toBe(true);
  });

  it('pairs a repost the next day', () => {
    expect(isSameListing(
      listing({title: '[FS][US-NC] 1TB matched SK hynix DDR3 ECC RDIMM RAM, 32 × 32GB'}),
      listing({title: '[FS][US-NC] 1TB matched SK hynix DDR3 ECC RDIMM, 32 × 32GB',
               postedAt: new Date(AT.getTime() + 26 * 3600_000)}),
    )).toBe(true);
  });

  it('pairs a cross-post retitled from the body when the body is the same', () => {
    expect(isSameListing(
      listing({title: '[FS][USA-W] MICRON RDIMMS DDR5 128 gb 7200 MHz 2r4', selftext: LONG_BODY}),
      listing({subreddit: 'hardwareswap', title: '[USA-WA] [H] PayPal[W] MICRON RDIMMS', selftext: LONG_BODY}),
    )).toBe(true);
  });

  it('keeps a seller\'s separate lots apart even when they share a template body', () => {
    expect(isSameListing(
      listing({title: '[FS][EU] 16x SKhynix 32GB DDR4-3200 ECC RDIMM (2Rx4) PC4-3200', selftext: LONG_BODY}),
      listing({title: '[FS][EU] 15x Micron 32GB DDR4-3200 ECC RDIMM (2Rx4) PC4-3200', selftext: LONG_BODY}),
    )).toBe(false);
  });

  it('keeps two models of one product line apart', () => {
    expect(isSameListing(
      listing({title: '[FS] [US-TX] Dell OptiPlex 7070 Micro (i7) PayPal (shipped)'}),
      listing({title: '[FS] [US-TX] Dell OptiPlex 5000 Micro (i5) PayPal (shipped)'}),
    )).toBe(false);
  });

  it('keeps a seller\'s DDR3 and DDR4 lots apart when the sizes match', () => {
    expect(isSameListing(
      listing({title: '[FS][US-TX] DDR4 ECC RDIMM 8GB 16GB 32GB 64GB'}),
      listing({title: '[FS][US-TX] DDR3 ECC RDIMM 8GB 16GB 32GB 64GB'}),
    )).toBe(false);
    expect(isSameListing(
      listing({title: '[FS][US-TX] RAM pulled from Dell R720 R730 servers - DDR4'}),
      listing({title: '[FS][US-TX] RAM pulled from Dell R720 R730 servers - DDR3'}),
    )).toBe(false);
  });

  it('keeps DDR3 and DDR4 lots apart across subreddits despite a template body', () => {
    expect(isSameListing(
      listing({title: '[FS][US-TX] 32GB DDR4 RDIMMs', selftext: LONG_BODY}),
      listing({subreddit: 'hardwareswap', title: '[USA-TX] [H] 16GB PC3-12800R RDIMMs [W] PayPal',
               selftext: LONG_BODY}),
    )).toBe(false);
  });

  it('reads the generation from the body when the titles are bare', () => {
    expect(isSameListing(
      listing({title: '[FS][US-TX] Server RAM', selftext: 'Lot of 32GB DDR4-2400 RDIMMs, $40 each.'}),
      listing({title: '[FS][US-TX] Server RAM', selftext: 'Lot of 16GB DDR3-1600 RDIMMs, $8 each.'}),
    )).toBe(false);
  });

  it('still pairs a cross-post that names one generation in either place', () => {
    expect(isSameListing(
      listing({title: '[FS] [USA-NY] 16 x 64GB DDR4 ECC RAM', selftext: 'PC4-2666V sticks, tested.'}),
      listing({subreddit: 'hardwareswap', title: '[USA-NY] [H] 16 x 64GB DDR4 ECC RAM [W] Paypal G&S'}),
    )).toBe(true);
  });

  it('needs the same author', () => {
    expect(isSameListing(
      listing({title: '[FS] 88x 16gb DDR5 UDIMM ECC RAM'}),
      listing({author: 'someone-else', title: '[FS] 88x 16gb DDR5 UDIMM ECC RAM'}),
    )).toBe(false);
  });

  it('never pairs deleted authors', () => {
    expect(isSameListing(
      listing({author: '[deleted]', title: '[FS] 88x 16gb DDR5 UDIMM ECC RAM'}),
      listing({author: '[deleted]', title: '[FS] 88x 16gb DDR5 UDIMM ECC RAM'}),
    )).toBe(false);
  });

  it('treats the same listing a week later as new', () => {
    expect(isSameListing(
      listing({title: '[FS] 88x 16gb DDR5 UDIMM ECC RAM'}),
      listing({title: '[FS] 88x 16gb DDR5 UDIMM ECC RAM', postedAt: new Date(AT.getTime() + 4 * 86_400_000)}),
    )).toBe(false);
  });
});
