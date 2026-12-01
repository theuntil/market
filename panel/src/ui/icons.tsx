import { HugeiconsIcon } from '@hugeicons/react';
import {
  Home01Icon, Coins01Icon, PlugSocketIcon, DatabaseIcon, ServerStack02Icon, Settings02Icon, UserGroupIcon, Shield01Icon, Key01Icon,
  Notification03Icon, News01Icon, Search01Icon, Add01Icon, Delete02Icon, PencilEdit02Icon, Copy01Icon, Link01Icon, Logout03Icon,
  Moon02Icon, Sun03Icon, Menu01Icon, MoreHorizontalIcon, Cancel01Icon, Tick02Icon, CheckmarkCircle02Icon, Alert02Icon, AlertCircleIcon,
  InformationCircleIcon, RefreshIcon, Upload04Icon, Image01Icon, Activity01Icon, Globe02Icon, Layers01Icon, Folder01Icon, Clock01Icon,
  Calendar03Icon, FilterHorizontalIcon, DragDropVerticalIcon, ArrowUp01Icon, ArrowDown01Icon, ArrowRight01Icon, ArrowLeft01Icon,
  ViewIcon, ViewOffSlashIcon, Mail01Icon, Message01Icon, WhatsappIcon, TelegramIcon, SmartPhone01Icon, CloudIcon, CodeIcon, ApiIcon,
  File01Icon, Download04Icon, PlayIcon, PauseIcon, FlashIcon, StarIcon, Tag01Icon, MinusSignIcon, CommandIcon, UnavailableIcon,
  SquareLock02Icon, FingerPrintIcon, QrCodeIcon, WorkflowSquare01Icon, DashboardSpeed01Icon, Timer01Icon, Archive02Icon, BotIcon, CpuIcon,
  Wifi01Icon, Bitcoin01Icon, DollarCircleIcon, ChartCandleIcon, AnalyticsUpIcon, ComputerTerminal01Icon, CheckListIcon, UserIcon,
  UserAdd01Icon, UserLock01Icon, Building03Icon, ArrowDataTransferHorizontalIcon, CloudServerIcon, HardDriveIcon, LinkSquare02Icon,
  Sorting05Icon, Loading03Icon, ChartHistogramIcon, ShieldKeyIcon, ComputerIcon, ZapIcon, WebhookIcon, WifiDisconnected01Icon,
  DatabaseSync01Icon, UserMultiple02Icon, Briefcase01Icon, PackageIcon, Layers02Icon, LeftToRightListBulletIcon, RssIcon,
  GlobalIcon, Sent02Icon, Location01Icon, ArrowUpRight01Icon, ChartLineData01Icon, Robot01Icon, DatabaseExportIcon,
} from '@hugeicons/core-free-icons';

export const I = {
  home: Home01Icon, coins: Coins01Icon, plug: PlugSocketIcon, database: DatabaseIcon, server: ServerStack02Icon, settings: Settings02Icon,
  users: UserGroupIcon, shield: Shield01Icon, key: Key01Icon, bell: Notification03Icon, news: News01Icon, search: Search01Icon, add: Add01Icon,
  trash: Delete02Icon, edit: PencilEdit02Icon, copy: Copy01Icon, link: Link01Icon, logout: Logout03Icon, moon: Moon02Icon, sun: Sun03Icon,
  menu: Menu01Icon, more: MoreHorizontalIcon, close: Cancel01Icon, check: Tick02Icon, checkCircle: CheckmarkCircle02Icon, warn: Alert02Icon,
  alert: AlertCircleIcon, info: InformationCircleIcon, refresh: RefreshIcon, upload: Upload04Icon, image: Image01Icon, activity: Activity01Icon,
  globe: Globe02Icon, layers: Layers01Icon, folder: Folder01Icon, clock: Clock01Icon, calendar: Calendar03Icon, filter: FilterHorizontalIcon,
  drag: DragDropVerticalIcon, up: ArrowUp01Icon, down: ArrowDown01Icon, right: ArrowRight01Icon, left: ArrowLeft01Icon, eye: ViewIcon,
  eyeOff: ViewOffSlashIcon, mail: Mail01Icon, message: Message01Icon, whatsapp: WhatsappIcon, telegram: TelegramIcon, phone: SmartPhone01Icon,
  cloud: CloudIcon, code: CodeIcon, api: ApiIcon, file: File01Icon, download: Download04Icon, play: PlayIcon, pause: PauseIcon, flash: FlashIcon,
  star: StarIcon, tag: Tag01Icon, minus: MinusSignIcon, command: CommandIcon, blocked: UnavailableIcon, lock: SquareLock02Icon,
  fingerprint: FingerPrintIcon, qr: QrCodeIcon, workflow: WorkflowSquare01Icon, speed: DashboardSpeed01Icon, timer: Timer01Icon,
  archive: Archive02Icon, bot: BotIcon, cpu: CpuIcon, wifi: Wifi01Icon, bitcoin: Bitcoin01Icon, dollar: DollarCircleIcon, candle: ChartCandleIcon,
  analytics: AnalyticsUpIcon, terminal: ComputerTerminal01Icon, checklist: CheckListIcon, user: UserIcon, userAdd: UserAdd01Icon,
  userLock: UserLock01Icon, building: Building03Icon, transfer: ArrowDataTransferHorizontalIcon, cloudServer: CloudServerIcon,
  disk: HardDriveIcon, external: LinkSquare02Icon, sort: Sorting05Icon, loading: Loading03Icon, histogram: ChartHistogramIcon,
  shieldKey: ShieldKeyIcon, computer: ComputerIcon, zap: ZapIcon, webhook: WebhookIcon, offline: WifiDisconnected01Icon, sync: DatabaseSync01Icon,
  people: UserMultiple02Icon, briefcase: Briefcase01Icon, package: PackageIcon, stack: Layers02Icon, list: LeftToRightListBulletIcon,
  rss: RssIcon, global: GlobalIcon, send: Sent02Icon, location: Location01Icon, arrowUpRight: ArrowUpRight01Icon, chart: ChartLineData01Icon,
  robot: Robot01Icon, export: DatabaseExportIcon,
};

export type IconData = (typeof I)[keyof typeof I];

export function Icon({ icon, size = 20, stroke = 1.7, className }: { icon: IconData; size?: number; stroke?: number; className?: string }) {
  return <HugeiconsIcon icon={icon} size={size} strokeWidth={stroke} color="currentColor" className={className} aria-hidden="true" />;
}
