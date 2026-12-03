import { ChangeDetectionStrategy, Component, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { Observable, forkJoin, of, timer } from 'rxjs';
import { catchError, map, scan, shareReplay, switchMap } from 'rxjs/operators';
import { SharedModule } from '@app/shared/shared.module';
import { StateService } from '@app/services/state.service';
import { SeoService } from '@app/services/seo.service';

// Hand-written types for dc-hub's explorer.v1.ExplorerService
// (drivechain-frontends dc-hub/server/proto/explorer/v1/explorer.proto), as
// proto3 JSON: uint64 is a string, Timestamp an RFC 3339 string, enums are
// their names, and zero-valued fields are left out altogether.
type ChainTipStatus =
  | 'CHAIN_TIP_STATUS_ACTIVE'
  | 'CHAIN_TIP_STATUS_NOT_ACTIVATED'
  | 'CHAIN_TIP_STATUS_UNREACHABLE'
  | 'CHAIN_TIP_STATUS_PROPOSED'
  | 'CHAIN_TIP_STATUS_NOT_MONITORED';

interface ChainTip {
  hash?: string;
  height?: string;
  timestamp?: string;
  status?: ChainTipStatus;
  mainchainBlockHash?: string;
  mainchainBlockHeight?: string;
}

interface SidechainTip {
  slot?: number;
  name?: string;
  repoUrl?: string;
  tip?: ChainTip;
}

// The response also has one field per sidechain (thunder, bitassets, ...),
// which predate the sidechains list.
interface GetChainTipsResponse {
  mainchain?: ChainTip;
  sidechains?: SidechainTip[];
}

interface ActiveSidechain {
  sidechainNumber?: number;
  title?: string;
  proposalHeight?: number;
  activationHeight?: number;
  voteCount?: number;
}

interface SidechainProposal {
  sidechainNumber?: number;
  title?: string;
  description?: string;
  descriptionHash?: string;
  voteCount?: number;
  proposalHeight?: number;
  proposalAge?: number;
  activationThreshold?: number;
}

interface ListSidechainsResponse {
  proposals?: SidechainProposal[];
  active?: ActiveSidechain[];
}

type SyncState = 'synced' | 'behind' | 'no-blocks' | 'unreachable' | 'not-monitored' | 'unknown';

interface SidechainCard {
  slot: number;
  name: string;
  repo?: string;
  community: boolean;
  activationHeight?: number;
  height?: number;
  hash?: string;
  // The latest L1 block the sidechain has processed; time in unix seconds.
  mainchainHeight?: number;
  mainchainTime?: number;
  sync: SyncState;
}

interface ProposalRow {
  slot: number;
  title: string;
  votes: number;
  threshold: number;
  proposalHeight?: number;
}

interface View {
  cards: SidechainCard[];
  proposals: ProposalRow[];
  // At least one ListSidechains answer has arrived.
  loaded: boolean;
  error: boolean;
}

const REFRESH_MS = 15_000;

@Component({
  selector: 'app-sidechains',
  templateUrl: './sidechains.component.html',
  styleUrls: ['./sidechains.component.scss'],
  imports: [CommonModule, SharedModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SidechainsComponent implements OnInit {
  view$: Observable<View | null>;

  constructor(
    private http: HttpClient,
    private stateService: StateService,
    private seoService: SeoService,
  ) {}

  ngOnInit(): void {
    this.seoService.setTitle($localize`Sidechains`);
    this.seoService.setDescription($localize`Active and proposed BIP300 sidechains, and how far each has synced.`);

    // Live data only: nothing to render server-side.
    if (!this.stateService.isBrowser) {
      this.view$ = of(null);
      return;
    }

    this.view$ = timer(0, REFRESH_MS).pipe(
      switchMap(() => forkJoin({
        tips: this.rpc<GetChainTipsResponse>('GetChainTips'),
        list: this.rpc<ListSidechainsResponse>('ListSidechains'),
      })),
      // A failed poll keeps the last good answer on screen, flagged as stale.
      scan((last, { tips, list }) => ({
        tips: tips ?? last.tips,
        list: list ?? last.list,
        error: !tips || !list,
      }), { tips: null, list: null, error: false }),
      map(({ tips, list, error }) => ({ ...this.toView(tips, list), error })),
      shareReplay({ bufferSize: 1, refCount: true }),
    );
  }

  // Connect's unary protocol: a JSON POST to /<service>/<method>. A failed
  // call yields null rather than erroring, which would end the timer.
  private rpc<T>(method: string): Observable<T | null> {
    return this.http.post<T>(`/explorer.v1.ExplorerService/${method}`, {}).pipe(
      catchError(() => of(null)),
    );
  }

  private toView(tips: GetChainTipsResponse | null, list: ListSidechainsResponse | null): Omit<View, 'error'> {
    // dc-hub reports a tip only for sidechains it runs a node for; any other
    // active slot is a third-party sidechain with no tip to show.
    const known = new Map((tips?.sidechains ?? []).map((sc) => [sc.slot ?? 0, sc]));
    const mainchainHash = tips?.mainchain?.hash;

    const cards = (list?.active ?? [])
      .map((sc): SidechainCard => {
        const slot = sc.sidechainNumber ?? 0;
        const ours = known.get(slot);
        const card: SidechainCard = {
          slot,
          name: ours?.name || sc.title?.trim() || $localize`Untitled sidechain`,
          repo: ours?.repoUrl,
          community: !ours,
          activationHeight: sc.activationHeight,
          sync: 'unknown',
        };
        const tip = ours?.tip;
        if (!tip) {
          return card;
        }
        if (tip.status === 'CHAIN_TIP_STATUS_UNREACHABLE') {
          card.sync = 'unreachable';
          return card;
        }
        if (tip.status === 'CHAIN_TIP_STATUS_NOT_MONITORED') {
          card.sync = 'not-monitored';
          return card;
        }
        card.height = tip.height !== undefined ? Number(tip.height) : 0;
        card.hash = tip.hash;
        card.mainchainHeight = tip.mainchainBlockHeight !== undefined ? Number(tip.mainchainBlockHeight) : undefined;
        card.mainchainTime = tip.timestamp ? Date.parse(tip.timestamp) / 1000 : undefined;
        if (!tip.hash) {
          card.sync = 'no-blocks';
        } else if (tip.mainchainBlockHash && mainchainHash) {
          card.sync = tip.mainchainBlockHash === mainchainHash ? 'synced' : 'behind';
        }
        return card;
      })
      .sort((a, b) => Number(a.community) - Number(b.community) || a.slot - b.slot);

    const proposals = (list?.proposals ?? [])
      .map((p): ProposalRow => ({
        slot: p.sidechainNumber ?? 0,
        title: p.title?.trim() || known.get(p.sidechainNumber ?? 0)?.name || $localize`Untitled sidechain`,
        votes: p.voteCount ?? 0,
        threshold: p.activationThreshold ?? 0,
        proposalHeight: p.proposalHeight,
      }))
      .sort((a, b) => b.votes - a.votes || a.slot - b.slot);

    return { cards, proposals, loaded: !!list };
  }
}
