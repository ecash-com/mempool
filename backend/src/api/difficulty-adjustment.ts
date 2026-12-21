import config from '../config';
import { IDifficultyAdjustment } from '../mempool.interfaces';
import blocks from './blocks';

export interface DifficultyAdjustment {
  progressPercent: number;       // Percent: 0 to 100
  difficultyChange: number;      // Percent: -75 to 300
  estimatedRetargetDate: number; // Unix time in ms
  remainingBlocks: number;       // Block count
  remainingTime: number;         // Duration of time in ms
  previousRetarget: number;      // Percent: -75 to 300
  previousTime: number;          // Unix time in ms
  nextRetargetHeight: number;    // Block Height
  timeAvg: number;               // Duration of time in ms
  adjustedTimeAvg;               // Expected block interval with hashrate implied over last 504 blocks
  timeOffset: number;            // (Testnet) Time since last block (cap @ 20min) in ms
  expectedBlocks: number;         // Block count
  asert?: AsertState;            // Set once the next block is retargeted by ASERT
}

export interface AsertState {
  activationHeight: number;      // Block height of the first ASERT-retargeted block
  anchorHeight: number;          // Block height whose bits every ASERT target derives from
  scheduleOffset: number;        // Seconds the tip runs ahead (+) of or behind (-) 10-minute spacing since the anchor
  blocksAhead: number;           // scheduleOffset in blocks
  nextBits: number;              // Exact bits of the next block
  nextDifficulty: number;
  nextChange: number;            // Percent: next block's difficulty vs the tip's
  sinceActivation: number;       // Percent: next block's difficulty vs the anchor's
  timeAvg: number;               // Average block interval since the anchor in ms
}

export interface AsertAnchor {
  activationHeight: number;
  anchorBits: number;
  anchorTime: number;            // Timestamp of the anchor block
  anchorParentTime: number;      // Timestamp of the anchor's parent, the ASERT reference time
}

/**
 * Calculate the difficulty increase/decrease by using the `bits` integer contained in two
 * block headers.
 *
 * Warning: Only compare `bits` from blocks in two adjacent difficulty periods. This code
 * assumes the maximum difference is x4 or /4 (as per the protocol) and will throw an
 * error if an exponent difference of 2 or more is seen.
 *
 * @param {number} oldBits The 32 bit `bits` integer from a block header.
 * @param {number} newBits The 32 bit `bits` integer from a block header in the next difficulty period.
 * @returns {number} A floating point decimal of the difficulty change from old to new.
 *          (ie. 21.3 means 21.3% increase in difficulty, -21.3 is a 21.3% decrease in difficulty)
 */
export function calcBitsDifference(oldBits: number, newBits: number): number {
  // Must be
  // - integer
  // - highest exponent is 0x20, so max value (as integer) is 0x207fffff
  // - min value is 1 (exponent = 0)
  // - highest bit of the number-part is +- sign, it must not be 1
  const verifyBits = (bits: number): void => {
    if (
      Math.floor(bits) !== bits ||
      bits > 0x207fffff ||
      bits < 1 ||
      (bits & 0x00800000) !== 0 ||
      (bits & 0x007fffff) === 0
    ) {
      throw new Error('Invalid bits');
    }
  };
  verifyBits(oldBits);
  verifyBits(newBits);

  // No need to mask exponents because we checked the bounds above
  const oldExp = oldBits >> 24;
  const newExp = newBits >> 24;
  const oldNum = oldBits & 0x007fffff;
  const newNum = newBits & 0x007fffff;
  // The diff can only possibly be 1, 0, -1
  // (because maximum difficulty change is x4 or /4 (2 bits up or down))
  let result: number;
  switch (newExp - oldExp) {
    // New less than old, target lowered, difficulty increased
    case -1:
      result = ((oldNum << 8) * 100) / newNum - 100;
      break;
    // Same exponent, compare numbers as is.
    case 0:
      result = (oldNum * 100) / newNum - 100;
      break;
    // Old less than new, target raised, difficulty decreased
    case 1:
      result = (oldNum * 100) / (newNum << 8) - 100;
      break;
    default:
      throw new Error('Impossible exponent difference');
  }

  // Min/Max values
  return result > 300 ? 300 : result < -75 ? -75 : result;
}

// eCash (ecash-com/bitcoin src/pow.cpp): from a network's EcashHeight
// difficulty retargets every 288 blocks, damped as
// new_target = old_target * (6T + actual) / 7T. Only mainnet sets one; every
// other network keeps Bitcoin's rule, as with EcashHeight=0 in Core.
const ECASH_HEIGHTS: Record<string, number> = { mainnet: 973728 };
export function epochLength(height: number, network: string): number {
  const ecashHeight = ECASH_HEIGHTS[network];
  return ecashHeight !== undefined && height >= ecashHeight ? 288 : 2016;
}

// eCash aserti3-2d, ported bit for bit from ecash-com/bitcoin src/pow.cpp
// CalculateASERTTarget. From the node's ecx_asert_height on, every block's
// target is the anchor's (the block before activation) scaled by 2^(drift /
// half-life), where drift is how far the chain runs behind 10-minute spacing
// since the anchor's parent. BigInt division truncates toward zero and >>
// floors, matching the C++ int64 arithmetic.
const ASERT_HALF_LIFE = 2 * 24 * 60 * 60;
const ASERT_RADIX = 1n << 16n;
const TARGET_SPACING = 600;
const POW_LIMITS: Record<string, bigint> = {
  mainnet: (1n << 224n) - 1n,
  testnet: (1n << 224n) - 1n,
  testnet4: (1n << 224n) - 1n,
  signet: 0x00000377ae000000000000000000000000000000000000000000000000000000n,
  regtest: 0x7fffff0000000000000000000000000000000000000000000000000000000000n,
};

function powLimit(network: string): bigint {
  return POW_LIMITS[network || 'mainnet'] ?? POW_LIMITS.mainnet;
}

function bitLength(n: bigint): number {
  return n === 0n ? 0 : n.toString(2).length;
}

export function bitsToTarget(bits: number): bigint {
  const size = bits >>> 24;
  const word = BigInt(bits & 0x007fffff);
  return size <= 3 ? word >> BigInt(8 * (3 - size)) : word << BigInt(8 * (size - 3));
}

export function targetToBits(target: bigint): number {
  let size = Math.ceil(bitLength(target) / 8);
  let compact = size <= 3 ? target << BigInt(8 * (3 - size)) : target >> BigInt(8 * (size - 3));
  if (compact & 0x00800000n) {
    compact >>= 8n;
    size++;
  }
  return (size * 0x1000000) + Number(compact);
}

// As Core's GetDifficulty, so values match the node's RPCs to the last digit.
export function bitsToDifficulty(bits: number): number {
  let shift = (bits >>> 24) & 0xff;
  let difficulty = 0x0000ffff / (bits & 0x00ffffff);
  while (shift < 29) {
    difficulty *= 256;
    shift++;
  }
  while (shift > 29) {
    difficulty /= 256;
    shift--;
  }
  return difficulty;
}

export function calcAsertBits(anchorBits: number, timeDiff: number, heightDiff: number, network = 'mainnet'): number {
  const limit = powLimit(network);
  const anchor = bitsToTarget(anchorBits);
  if (anchor <= 0n || anchor > limit || heightDiff < 0) {
    return 0;
  }
  const expected = TARGET_SPACING * (heightDiff + 1);
  if (timeDiff >= expected + 256 * ASERT_HALF_LIFE) {
    return targetToBits(limit);
  }
  if (timeDiff <= expected - 256 * ASERT_HALF_LIFE) {
    return targetToBits(1n);
  }

  const exponent = BigInt(timeDiff - expected) * ASERT_RADIX / BigInt(ASERT_HALF_LIFE);
  const frac = BigInt.asUintN(16, exponent);
  const factor = ASERT_RADIX + (BigInt.asUintN(64,
    195766423245049n * frac + 971821376n * frac * frac + 5127n * frac * frac * frac + (1n << 47n)
  ) >> 48n);

  const anchorShift = Math.max(0, bitLength(anchor) - 23);
  let target = (anchor >> BigInt(anchorShift)) * factor;
  const shift = Number(exponent >> 16n) + anchorShift - 16;
  if (shift < 0) {
    target >>= BigInt(-shift);
  } else {
    if (shift >= 256 || target > (limit >> BigInt(shift))) {
      return targetToBits(limit);
    }
    target <<= BigInt(shift);
  }
  return targetToBits(target < 1n ? 1n : target > limit ? limit : target);
}

export function calcAsertState(
  anchor: AsertAnchor,
  tip: { height: number, timestamp: number, bits: number },
  network: string,
): AsertState {
  const anchorHeight = anchor.activationHeight - 1;
  const heightDiff = tip.height - anchorHeight;
  const timeDiff = tip.timestamp - anchor.anchorParentTime;
  const scheduleOffset = TARGET_SPACING * (heightDiff + 1) - timeDiff;
  const nextBits = calcAsertBits(anchor.anchorBits, timeDiff, heightDiff, network);
  const nextDifficulty = bitsToDifficulty(nextBits);
  return {
    activationHeight: anchor.activationHeight,
    anchorHeight,
    scheduleOffset,
    blocksAhead: scheduleOffset / TARGET_SPACING,
    nextBits,
    nextDifficulty,
    nextChange: (nextDifficulty / bitsToDifficulty(tip.bits) - 1) * 100,
    sinceActivation: (nextDifficulty / bitsToDifficulty(anchor.anchorBits) - 1) * 100,
    timeAvg: heightDiff > 0 ? Math.floor((tip.timestamp - anchor.anchorTime) / heightDiff * 1000) : TARGET_SPACING * 1000,
  };
}

// Under ASERT there is no epoch: the legacy fields describe the next block,
// so API clients and the ETA code see one-block "retargets".
export function asertDifficultyAdjustment(
  asert: AsertState,
  tip: { height: number, timestamp: number, bits: number },
  parentBits: number | null,
  nowSeconds: number,
): DifficultyAdjustment {
  return {
    progressPercent: 0,
    difficultyChange: asert.nextChange,
    estimatedRetargetDate: nowSeconds * 1000 + asert.timeAvg,
    remainingBlocks: 1,
    remainingTime: asert.timeAvg,
    previousRetarget: parentBits ? (bitsToDifficulty(tip.bits) / bitsToDifficulty(parentBits) - 1) * 100 : 0,
    previousTime: tip.timestamp,
    nextRetargetHeight: tip.height + 1,
    timeAvg: asert.timeAvg,
    adjustedTimeAvg: asert.timeAvg,
    timeOffset: 0,
    expectedBlocks: 0,
    asert,
  };
}

export function calcDifficultyAdjustment(
  DATime: number,
  quarterEpochTime: number | null,
  nowSeconds: number,
  blockHeight: number,
  previousRetarget: number,
  network: string,
  latestBlockTimestamp: number,
): DifficultyAdjustment {
  const EPOCH_BLOCK_LENGTH = epochLength(blockHeight + 1, network);
  const ecash = EPOCH_BLOCK_LENGTH !== 2016;
  const BLOCK_SECONDS_TARGET = 600; // Bitcoin mainnet
  const TESTNET_MAX_BLOCK_SECONDS = 1200; // Bitcoin testnet

  const diffSeconds = Math.max(0, nowSeconds - DATime);
  const blocksInEpoch = (blockHeight >= 0) ? blockHeight % EPOCH_BLOCK_LENGTH : 0;
  const progressPercent = (blockHeight >= 0) ? blocksInEpoch / EPOCH_BLOCK_LENGTH * 100 : 100;
  const remainingBlocks = EPOCH_BLOCK_LENGTH - blocksInEpoch;
  const nextRetargetHeight = (blockHeight >= 0) ? blockHeight + remainingBlocks : 0;
  const expectedBlocks = diffSeconds / BLOCK_SECONDS_TARGET;
  const actualTimespan = (blocksInEpoch === EPOCH_BLOCK_LENGTH - 1 ? latestBlockTimestamp : nowSeconds) - DATime;

  let difficultyChange = 0;
  let timeAvgSecs = blocksInEpoch ? diffSeconds / blocksInEpoch : BLOCK_SECONDS_TARGET;
  let adjustedTimeAvgSecs = timeAvgSecs;

  // for the first 504 blocks of the epoch, calculate the expected avg block interval
  // from a sliding window over the last 504 blocks
  if (quarterEpochTime && !ecash && blocksInEpoch < 503) {
    const timeLastEpoch = DATime - quarterEpochTime;
    const adjustedTimeLastEpoch = timeLastEpoch * (1 + (previousRetarget / 100));
    const adjustedTimeSpan = diffSeconds + adjustedTimeLastEpoch;
    adjustedTimeAvgSecs = adjustedTimeSpan / 503;
    difficultyChange = (BLOCK_SECONDS_TARGET / (adjustedTimeSpan / 504) - 1) * 100;
  } else {
    difficultyChange = (BLOCK_SECONDS_TARGET / (actualTimespan / (blocksInEpoch + 1)) - 1) * 100;
  }

  if (ecash) {
    // actual/T, clamped to [1/4, 4], fed through the damped retarget
    const ratio = Math.min(Math.max(100 / (difficultyChange + 100), 0.25), 4);
    difficultyChange = (7 / (6 + ratio) - 1) * 100;
  }

  // Max increase is x4 (+300%)
  if (difficultyChange > 300) {
    difficultyChange = 300;
  }
  // Max decrease is /4 (-75%)
  if (difficultyChange < -75) {
    difficultyChange = -75;
  }

  // Testnet difficulty is set to 1 after 20 minutes of no blocks,
  // therefore the time between blocks will always be below 20 minutes (1200s).
  let timeOffset = 0;
  if (network === 'testnet') {
    if (timeAvgSecs > TESTNET_MAX_BLOCK_SECONDS) {
      timeAvgSecs = TESTNET_MAX_BLOCK_SECONDS;
    }

    const secondsSinceLastBlock = nowSeconds - latestBlockTimestamp;
    if (secondsSinceLastBlock + timeAvgSecs > TESTNET_MAX_BLOCK_SECONDS) {
      timeOffset = -Math.min(secondsSinceLastBlock, TESTNET_MAX_BLOCK_SECONDS) * 1000;
    }
  }

  const timeAvg = Math.floor(timeAvgSecs * 1000);
  const adjustedTimeAvg = Math.floor(adjustedTimeAvgSecs * 1000);
  const remainingTime = remainingBlocks * adjustedTimeAvg;
  const estimatedRetargetDate = remainingTime + nowSeconds * 1000;

  return {
    progressPercent,
    difficultyChange,
    estimatedRetargetDate,
    remainingBlocks,
    remainingTime,
    previousRetarget,
    previousTime: DATime,
    nextRetargetHeight,
    timeAvg,
    adjustedTimeAvg,
    timeOffset,
    expectedBlocks,
  };
}

class DifficultyAdjustmentApi {
  public getDifficultyAdjustment(): IDifficultyAdjustment | null {
    const DATime = blocks.getLastDifficultyAdjustmentTime();
    const previousRetarget = blocks.getPreviousDifficultyRetarget();
    const blockHeight = blocks.getCurrentBlockHeight();
    const blocksCache = blocks.getBlocks();
    const latestBlock = blocksCache[blocksCache.length - 1];
    if (!latestBlock) {
      return null;
    }
    const nowSeconds = Math.floor(new Date().getTime() / 1000);

    const anchor = blocks.getAsertAnchor();
    if (anchor && latestBlock.height + 1 >= anchor.activationHeight) {
      const parent = blocksCache[blocksCache.length - 2];
      const parentBits = parent?.height === latestBlock.height - 1 ? parent.bits : null;
      const asert = calcAsertState(anchor, latestBlock, config.MEMPOOL.NETWORK);
      return asertDifficultyAdjustment(asert, latestBlock, parentBits, nowSeconds);
    }

    const quarterEpochBlockTime = blocks.getQuarterEpochBlockTime();

    return calcDifficultyAdjustment(
      DATime, quarterEpochBlockTime, nowSeconds, blockHeight, previousRetarget,
      config.MEMPOOL.NETWORK, latestBlock.timestamp
    );
  }
}

export default new DifficultyAdjustmentApi();
