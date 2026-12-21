import {
  asertDifficultyAdjustment,
  bitsToDifficulty,
  calcAsertBits,
  calcAsertState,
  calcBitsDifference,
  calcDifficultyAdjustment,
  DifficultyAdjustment,
  epochLength,
  targetToBits,
} from '../../api/difficulty-adjustment';

describe('Mempool Difficulty Adjustment', () => {
  test('should calculate Difficulty Adjustments properly', () => {
    const dt = (dtString) => {
      return Math.floor(new Date(dtString).getTime() / 1000);
    };

    const vectors = [
      [ // Vector 1 (normal adjustment)
        [ // Inputs
          dt('2024-02-02T15:42:06.000Z'), // Last DA time (in seconds)
          dt('2024-02-08T14:43:05.000Z'), // timestamp of 504 blocks ago (in seconds)
          dt('2024-02-11T22:43:01.000Z'), // Current time (now) (in seconds)
          830027,                         // Current block height
          7.333505241141637,             // Previous retarget % (Passed through)
          'mainnet',                      // Network (if testnet, next value is non-zero)
          0,                              // Latest block timestamp in seconds (only used if difficulty already locked in)
        ],
        { // Expected Result
          progressPercent: 71.97420634920636,
          difficultyChange: 8.512745140778843,
          estimatedRetargetDate: 1708004001715,
          remainingBlocks: 565,
          remainingTime: 312620715,
          previousRetarget: 7.333505241141637,
          previousTime: 1706888526,
          nextRetargetHeight: 830592,
          timeAvg: 553311,
          adjustedTimeAvg: 553311,
          timeOffset: 0,
          expectedBlocks: 1338.0916666666667,
        },
      ],
      [ // Vector 2 (within quarter-epoch overlap)
        [ // Inputs
          dt('2022-08-18T11:07:00.000Z'), // Last DA time (in seconds)
          dt('2022-08-16T03:16:54.000Z'), // timestamp of 504 blocks ago (in seconds)
          dt('2022-08-19T14:03:53.000Z'), // Current time (now) (in seconds)
          750134,                         // Current block height
          0.6280047707459726,             // Previous retarget % (Passed through)
          'mainnet',                      // Network (if testnet, next value is non-zero)
          0,                              // Latest block timestamp in seconds (only used if difficulty already locked in)
        ],
        { // Expected Result
          progressPercent: 9.027777777777777,
          difficultyChange: 1.0420538959004633,
          estimatedRetargetDate: 1662009048328,
          remainingBlocks: 1834,
          remainingTime: 1091215328,
          previousRetarget: 0.6280047707459726,
          previousTime: 1660820820,
          nextRetargetHeight: 751968,
          timeAvg: 533038,
          adjustedTimeAvg: 594992,
          timeOffset: 0,
          expectedBlocks: 161.68833333333333,
        },
      ],
      [ // Vector 3 (testnet)
        [ // Inputs
          dt('2022-08-18T11:07:00.000Z'), // Last DA time (in seconds)
          dt('2022-08-16T03:16:54.000Z'), // timestamp of 504 blocks ago (in seconds)
          dt('2022-08-19T14:03:53.000Z'), // Current time (now) (in seconds)
          750134,                         // Current block height
          0.6280047707459726,             // Previous retarget % (Passed through)
          'testnet',                      // Network
          dt('2022-08-19T13:52:46.000Z'), // Latest block timestamp in seconds
        ],
        { // Expected Result is same other than timeOffset
          progressPercent: 9.027777777777777,
          difficultyChange: 1.0420538959004633,
          estimatedRetargetDate: 1662009048328,
          remainingBlocks: 1834,
          remainingTime: 1091215328,
          previousTime: 1660820820,
          previousRetarget: 0.6280047707459726,
          nextRetargetHeight: 751968,
          timeAvg: 533038,
          adjustedTimeAvg: 594992,
          timeOffset: -667000, // 11 min 7 seconds since last block (testnet only)
          // If we add time avg to abs(timeOffset) it makes exactly 1200000 ms, or 20 minutes
          expectedBlocks: 161.68833333333333,
        },
      ],
      [ // Vector 4 (mainnet lock-in (epoch ending 788255))
        [ // Inputs
          dt('2023-04-20T09:57:33.000Z'), // Last DA time (in seconds)
          dt('2022-08-16T03:16:54.000Z'), // timestamp of 504 blocks ago (in seconds)
          dt('2023-05-04T14:54:09.000Z'), // Current time (now) (in seconds)
          788255,                         // Current block height
          1.7220298879531821,             // Previous retarget % (Passed through)
          'mainnet',                      // Network (if testnet, next value is non-zero)
          dt('2023-05-04T14:54:26.000Z'), // Latest block timestamp in seconds
        ],
        { // Expected Result
          progressPercent: 99.95039682539682,
          difficultyChange: -1.4512637555574193,
          estimatedRetargetDate: 1683212658129,
          remainingBlocks: 1,
          remainingTime: 609129,
          previousRetarget: 1.7220298879531821,
          previousTime: 1681984653,
          nextRetargetHeight: 788256,
          timeAvg: 609129,
          adjustedTimeAvg: 609129,
          timeOffset: 0,
          expectedBlocks: 2045.66,
        },
      ],
      [ // Vector 3 (eCash: 288-block damped retarget)
        [ // Inputs
          1793769985,                     // Last DA time (block 982944)
          1793665925,                     // timestamp of 504 blocks ago (ignored after eCash fork)
          1794063663,                     // Current time (now)
          983191,                         // Current block height
          5.989622875596723,              // Previous retarget %
          'mainnet',
          1794059736,                     // Latest block timestamp
        ],
        { // Expected Result
          progressPercent: 85.76388888888889,
          difficultyChange: -12.210761598613718,
          estimatedRetargetDate: 1794112411139,
          remainingBlocks: 41,
          remainingTime: 48748139,
          previousRetarget: 5.989622875596723,
          previousTime: 1793769985,
          nextRetargetHeight: 983232,
          timeAvg: 1188979,
          adjustedTimeAvg: 1188979,
          timeOffset: 0,
          expectedBlocks: 489.4633333333333,
        },
      ],
    ] as [[number, number, number, number, number, string, number], DifficultyAdjustment][];

    for (const vector of vectors) {
      const result = calcDifficultyAdjustment(...vector[0]);
      // previousRetarget is passed through untouched
      expect(result.previousRetarget).toStrictEqual(vector[0][4]);
      expect(result).toStrictEqual(vector[1]);
    }
  });

  test('should apply the eCash retarget only on networks that forked', () => {
    expect(epochLength(973727, 'mainnet')).toEqual(2016);
    expect(epochLength(973728, 'mainnet')).toEqual(288);
    expect(epochLength(973728, 'signet')).toEqual(2016);
    expect(epochLength(973728, 'testnet4')).toEqual(2016);

    // Vector 3's inputs on signet: Bitcoin's undamped 2016-block retarget
    const DATime = 1793769985;
    const now = 1794063663;
    const result = calcDifficultyAdjustment(DATime, 1793665925, now, 983191, 5.989622875596723, 'signet', 1794059736);
    const blocksInEpoch = 983191 % 2016;
    expect(result.remainingBlocks).toEqual(2016 - blocksInEpoch);
    expect(result.nextRetargetHeight).toEqual(983808);
    expect(result.progressPercent).toEqual(blocksInEpoch / 2016 * 100);
    expect(result.difficultyChange).toEqual((600 / ((now - DATime) / (blocksInEpoch + 1)) - 1) * 100);
  });

  // ECX mainnet: ASERT from 987840, anchored on 987839 (bits 0x181c90fe),
  // whose parent 987838 has timestamp 1797845353.
  const ecxAnchor = {
    activationHeight: 987840,
    anchorBits: 0x181c90fe,
    anchorTime: 1797845976,
    anchorParentTime: 1797845353,
  };

  test('should reproduce the node\'s ASERT bits for real ECX mainnet blocks', () => {
    // [previous block height, its timestamp, bits of the block after it]
    const vectors: [number, number, number][] = [
      [987839, 1797845976, 0x181c91a9], // first ASERT block
      [987840, 1797846009, 0x181c8125],
      [987866, 1797862912, 0x181ca74f],
      [987880, 1797867119, 0x181c2d3b], // bits repeat across 987880 -> 987881
      [987901, 1797876687, 0x181bd631],
      [987904, 1797876555, 0x181b9f3c], // timestamp below its parent's
      [987905, 1797877032, 0x181b9bc7], // the node's getmininginfo.next.bits
    ];
    for (const [height, timestamp, nextBits] of vectors) {
      const bits = calcAsertBits(ecxAnchor.anchorBits, timestamp - ecxAnchor.anchorParentTime, height - 987839);
      expect(bits.toString(16)).toEqual(nextBits.toString(16));
    }
  });

  test('should clamp ASERT to the proof-of-work limit and to 1', () => {
    expect(targetToBits((1n << 224n) - 1n)).toEqual(0x1d00ffff);
    const day = 24 * 60 * 60;
    expect(calcAsertBits(0x181c90fe, 600 + 256 * 2 * day, 0)).toEqual(0x1d00ffff);
    expect(calcAsertBits(0x181c90fe, 600 - 256 * 2 * day, 0)).toEqual(0x01010000);
    // Two days late halves the difficulty: the target doubles
    expect(calcAsertBits(0x1c00ffff, 600 + 2 * day, 0)).toEqual(0x1c01fffe);
  });

  test('should compute difficulty from bits as the node does', () => {
    expect(bitsToDifficulty(0x1d00ffff)).toEqual(1);
    expect(bitsToDifficulty(0x181b9f3c)).toEqual(39805027922.49196);
    expect(bitsToDifficulty(0x181b9bc7)).toEqual(39824497583.00085);
  });

  test('should describe the next block under ASERT', () => {
    const tip = { height: 987905, timestamp: 1797877032, bits: 0x181b9f3c };
    const asert = calcAsertState(ecxAnchor, tip, 'mainnet');
    expect(asert.activationHeight).toEqual(987840);
    expect(asert.anchorHeight).toEqual(987839);
    expect(asert.scheduleOffset).toEqual(8521); // 67 blocks * 600 s - 31679 s
    expect(asert.blocksAhead).toBeCloseTo(14.2017, 4);
    expect(asert.nextBits).toEqual(0x181b9bc7);
    expect(asert.nextDifficulty).toEqual(39824497583.00085);
    expect(asert.nextChange).toBeCloseTo(0.04891, 5);
    expect(asert.sinceActivation).toBeCloseTo(3.4695, 4);
    expect(asert.timeAvg).toEqual(470545); // (1797877032 - 1797845976) / 66 blocks

    const da = asertDifficultyAdjustment(asert, tip, 0x181ba1f9, 1797877400);
    expect(da.asert).toBe(asert);
    expect(da.difficultyChange).toEqual(asert.nextChange);
    expect(da.remainingBlocks).toEqual(1);
    expect(da.nextRetargetHeight).toEqual(987906);
    expect(da.previousTime).toEqual(tip.timestamp);
    expect(da.previousRetarget).toBeCloseTo((bitsToDifficulty(0x181b9f3c) / bitsToDifficulty(0x181ba1f9) - 1) * 100, 10);
    expect(da.estimatedRetargetDate).toEqual(1797877400 * 1000 + 470545);
  });

  test('should calculate Difficulty change from bits fields of two blocks', () => {
    // Check same exponent + check min max for output
    expect(calcBitsDifference(0x1d000200, 0x1d000100)).toEqual(100);
    expect(calcBitsDifference(0x1d000400, 0x1d000100)).toEqual(300);
    expect(calcBitsDifference(0x1d000800, 0x1d000100)).toEqual(300); // Actually 700
    expect(calcBitsDifference(0x1d000100, 0x1d000200)).toEqual(-50);
    expect(calcBitsDifference(0x1d000100, 0x1d000400)).toEqual(-75);
    expect(calcBitsDifference(0x1d000100, 0x1d000800)).toEqual(-75); // Actually -87.5
    // Check new higher exponent
    expect(calcBitsDifference(0x1c000200, 0x1d000001)).toEqual(100);
    expect(calcBitsDifference(0x1c000400, 0x1d000001)).toEqual(300);
    expect(calcBitsDifference(0x1c000800, 0x1d000001)).toEqual(300);
    expect(calcBitsDifference(0x1c000100, 0x1d000002)).toEqual(-50);
    expect(calcBitsDifference(0x1c000100, 0x1d000004)).toEqual(-75);
    expect(calcBitsDifference(0x1c000100, 0x1d000008)).toEqual(-75);
    // Check new lower exponent
    expect(calcBitsDifference(0x1d000002, 0x1c000100)).toEqual(100);
    expect(calcBitsDifference(0x1d000004, 0x1c000100)).toEqual(300);
    expect(calcBitsDifference(0x1d000008, 0x1c000100)).toEqual(300);
    expect(calcBitsDifference(0x1d000001, 0x1c000200)).toEqual(-50);
    expect(calcBitsDifference(0x1d000001, 0x1c000400)).toEqual(-75);
    expect(calcBitsDifference(0x1d000001, 0x1c000800)).toEqual(-75);
    // Check error when exponents are too far apart
    expect(() => calcBitsDifference(0x1d000001, 0x1a000800)).toThrow(
      /Impossible exponent difference/
    );
    // Check invalid inputs
    expect(() => calcBitsDifference(0x7f000001, 0x1a000800)).toThrow(
      /Invalid bits/
    );
    expect(() => calcBitsDifference(0, 0x1a000800)).toThrow(/Invalid bits/);
    expect(() => calcBitsDifference(100.2783, 0x1a000800)).toThrow(
      /Invalid bits/
    );
    expect(() => calcBitsDifference(0x00800000, 0x1a000800)).toThrow(
      /Invalid bits/
    );
    expect(() => calcBitsDifference(0x1c000000, 0x1a000800)).toThrow(
      /Invalid bits/
    );
  });
});
