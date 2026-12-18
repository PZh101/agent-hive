import type { ReactNode, SVGProps } from 'react';

export interface IconProps {
  size?: number;
  className?: string;
}

type SvgRest = Omit<SVGProps<SVGSVGElement>, 'width' | 'height' | 'viewBox' | 'children'>;

function strokeIcon(paths: ReactNode, displayName: string) {
  function Icon({ size = 16, className, ...rest }: IconProps & SvgRest) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
        className={className}
        aria-hidden="true"
        focusable="false"
        data-icon={displayName}
        {...rest}
      >
        {paths}
      </svg>
    );
  }
  Icon.displayName = displayName;
  return Icon;
}

/* ============================== Engine icons ============================== */

/** Claude Code：星芒 + 终端提示符风格图标 */
export function ClaudeCodeIcon({ size = 16, className, ...rest }: IconProps & SvgRest) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={className}
      aria-hidden="true"
      focusable="false"
      data-icon="claude-code"
      {...rest}
    >
      <path
        d="M12 2.4c.95 5.05 2.15 6.25 7.2 7.2-5.05.95-6.25 2.15-7.2 7.2-.95-5.05-2.15-6.25-7.2-7.2 5.05-.95 6.25-2.15 7.2-7.2Z"
        fill="currentColor"
      />
      <path
        d="M18.9 15.1c.36 1.95.92 2.51 2.87 2.87-1.95.36-2.51.92-2.87 2.87-.36-1.95-.92-2.51-2.87-2.87 1.95-.36 2.51-.92 2.87-2.87Z"
        fill="currentColor"
        opacity="0.78"
      />
      <path
        d="M5.4 16.1c.28 1.5.7 1.92 2.2 2.2-1.5.28-1.92.7-2.2 2.2-.28-1.5-.7-1.92-2.2-2.2 1.5-.28 1.92-.7 2.2-2.2Z"
        fill="currentColor"
        opacity="0.58"
      />
      <path
        d="M5.1 4.6 6.4 5.9M4.7 7.3h1.8"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        opacity="0.8"
      />
    </svg>
  );
}

/** Pi：π 图标 */
export function PiIcon({ size = 16, className, ...rest }: IconProps & SvgRest) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={className}
      aria-hidden="true"
      focusable="false"
      data-icon="pi"
      {...rest}
    >
      <path
        d="M3.6 7.1c3.9-1.35 12.9-1.35 16.8 0"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
      <path
        d="M8.3 7.9v9.8M14.9 7.9v9.8"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
      <path
        d="M14.9 7.9c0 3 .25 5.3 1.05 6.8"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinecap="round"
        opacity="0.82"
      />
    </svg>
  );
}

/* ============================== UI icons ============================== */

export const FolderIcon = strokeIcon(
  <>
    <path d="M3 7.2A2.2 2.2 0 0 1 5.2 5h3.7l2 2.1h7.9A2.2 2.2 0 0 1 21 9.3v7.5a2.2 2.2 0 0 1-2.2 2.2H5.2A2.2 2.2 0 0 1 3 16.8V7.2Z" />
  </>,
  'folder',
);

export const PlusIcon = strokeIcon(
  <>
    <path d="M12 5v14M5 12h14" />
  </>,
  'plus',
);

export const EditIcon = strokeIcon(
  <>
    <path d="M4 20h4.2L18.7 9.5a2.3 2.3 0 0 0-3.2-3.2L5 16.8V20Z" />
    <path d="M13.8 7l3.2 3.2" />
  </>,
  'edit',
);

export const CloseIcon = strokeIcon(
  <>
    <path d="M6 6l12 12M18 6 6 18" />
  </>,
  'close',
);

export const RefreshIcon = strokeIcon(
  <>
    <path d="M20 11.5a8 8 0 0 0-14.3-4.2L4 9" />
    <path d="M4 4.5V9h4.5" />
    <path d="M4 12.5a8 8 0 0 0 14.3 4.2L20 15" />
    <path d="M20 19.5V15h-4.5" />
  </>,
  'refresh',
);

export const SendIcon = strokeIcon(
  <>
    <path d="M21 3 10.5 13.5" />
    <path d="M21 3l-6.6 18-3.9-7.5L3 9.6 21 3Z" />
  </>,
  'send',
);

export const ArrowLeftIcon = strokeIcon(
  <>
    <path d="M19 12H5" />
    <path d="M11 6l-6 6 6 6" />
  </>,
  'arrow-left',
);

export const ChevronRightIcon = strokeIcon(
  <>
    <path d="M9 6l6 6-6 6" />
  </>,
  'chevron-right',
);

export const SessionIcon = strokeIcon(
  <>
    <rect x="3" y="4.5" width="18" height="15" rx="2.5" />
    <path d="M7 9.5l3 2.6-3 2.6" />
    <path d="M12.5 15h4.5" />
  </>,
  'session',
);

export const BusIcon = strokeIcon(
  <>
    <path d="M12 3 3 7.8l9 4.8 9-4.8L12 3Z" />
    <path d="M3 12.2l9 4.8 9-4.8" />
    <path d="M3 16.5l9 4.8 9-4.8" />
  </>,
  'bus',
);

export const MenuIcon = strokeIcon(
  <>
    <path d="M4 7h16M4 12h16M4 17h16" />
  </>,
  'menu',
);

export const CheckIcon = strokeIcon(
  <>
    <path d="M5 12.5l4.4 4.4L19.2 7" />
  </>,
  'check',
);

export const TrashIcon = strokeIcon(
  <>
    <path d="M4 7h16" />
    <path d="M9.5 7V4h5v3" />
    <path d="M6.5 7l1 12.2a1.5 1.5 0 0 0 1.5 1.3h6a1.5 1.5 0 0 0 1.5-1.3L17.5 7" />
    <path d="M10 11v5.5M14 11v5.5" />
  </>,
  'trash',
);

export const PlayIcon = strokeIcon(
  <>
    <path d="M7 4.5 19 12 7 19.5v-15Z" />
  </>,
  'play',
);

export const BotIcon = strokeIcon(
  <>
    <rect x="4" y="8" width="16" height="11" rx="3" />
    <path d="M12 8V5.2M12 4v.2" />
    <circle cx="9" cy="13" r="1.1" fill="currentColor" stroke="none" />
    <circle cx="15" cy="13" r="1.1" fill="currentColor" stroke="none" />
    <path d="M9.5 16.3h5" />
  </>,
  'bot',
);

export const CopyIcon = strokeIcon(
  <>
    <rect x="9" y="9" width="11" height="11" rx="2" />
    <path d="M15 9V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h3" />
  </>,
  'copy',
);

export const HistoryIcon = strokeIcon(
  <>
    <path d="M3.5 12a8.5 8.5 0 1 0 2.4-6" />
    <path d="M3.5 4.5V9H8" />
    <path d="M12 8v4.5l3 1.8" />
  </>,
  'history',
);
