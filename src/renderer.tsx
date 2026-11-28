import {
  FormEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode,
  useEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';
import './style/index.css';

interface PhotoWithThumbnail extends Photo {
  thumbnail: string;
}

interface PhotoPreviewState {
  photo: PhotoWithThumbnail;
  imageSrc: string | null;
}

interface PhotoZoomState {
  scale: number;
  x: number;
  y: number;
  isAnimating: boolean;
}

const minPhotoZoom = 1;
const maxPhotoZoom = 5;
const doubleClickPhotoZoom = 2.5;
const photoPreviewInfoStorageKey = 'photos-organizer:preview-info-open';
const defaultPhotoZoom: PhotoZoomState = {
  scale: 1,
  x: 0,
  y: 0,
  isAnimating: false,
};

interface ProfileMenuPosition {
  top: number;
  left: number;
}

type ContextMenuState =
  | { kind: 'album'; album: PhotoAlbum; x: number; y: number }
  | { kind: 'photo'; photo: PhotoWithThumbnail; x: number; y: number };

interface AlbumHierarchyNode extends AlbumHierarchyLevel {
  key: string;
  children: AlbumHierarchyNode[];
  sortDate?: string;
  album?: PhotoAlbum;
}

const deleteHoldDurationMs = 4000;
const deleteConfirmFadeDurationMs = 180;

const defaultAlbumSettings: AlbumSettings = {
  hierarchyLabels: ['Tahun', 'Nama Paket', 'Grup'],
  nameByDepartureDate: false,
};

const createAlbumHierarchy = (labels: string[]): AlbumHierarchyLevel[] =>
  labels.map((label) => ({ label, value: '' }));

const formatDepartureDate = (departureDate: string): string => {
  if (!departureDate) {
    return '';
  }
  return new Intl.DateTimeFormat('id-ID', {
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  }).format(new Date(`${departureDate}T00:00:00.000Z`));
};

function createAlbumHierarchyTree(albums: PhotoAlbum[]): AlbumHierarchyNode[] {
  const root: AlbumHierarchyNode[] = [];

  for (const album of albums) {
    let levelNodes = root;
    const path: AlbumHierarchyLevel[] = [];

    album.hierarchy.forEach((level, index) => {
      path.push(level);
      const isLeaf = index === album.hierarchy.length - 1;
      const key = JSON.stringify({
        path,
        departureDate: isLeaf ? album.start_date : '',
      });
      let node = levelNodes.find(
        (candidate) =>
          candidate.label === level.label &&
          candidate.value === level.value &&
          (!isLeaf ||
            !candidate.album ||
            candidate.album.start_date === album.start_date),
      );
      if (!node) {
        node = { ...level, key, children: [] };
        levelNodes.push(node);
      }

      if (isLeaf) {
        node.album = album;
        node.sortDate = album.start_date || undefined;
      }
      levelNodes = node.children;
    });
  }

  const sortNodes = (nodes: AlbumHierarchyNode[]): string | undefined => {
    let earliestDate: string | undefined;
    for (const node of nodes) {
      const childDate = sortNodes(node.children);
      const candidates = [node.sortDate, childDate].filter(
        (date): date is string => Boolean(date),
      );
      node.sortDate = candidates.sort()[0];
      if (node.sortDate && (!earliestDate || node.sortDate < earliestDate)) {
        earliestDate = node.sortDate;
      }
    }
    nodes.sort((left, right) => {
      if (left.sortDate && right.sortDate) {
        const dateOrder = left.sortDate.localeCompare(right.sortDate);
        if (dateOrder !== 0) {
          return dateOrder;
        }
      } else if (left.sortDate) {
        return -1;
      } else if (right.sortDate) {
        return 1;
      }
      return (
        left.label.localeCompare(right.label) ||
        left.value.localeCompare(right.value, undefined, { numeric: true })
      );
    });
    return earliestDate;
  };
  sortNodes(root);
  return root;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const units = ['KB', 'MB', 'GB', 'TB'];
  let size = bytes / 1024;
  let unitIndex = 0;
  while (size >= 1024 && unitIndex < units.length - 1) {
    size /= 1024;
    unitIndex += 1;
  }
  return `${size.toFixed(size >= 10 ? 0 : 1)} ${units[unitIndex]}`;
}

function formatPhotoDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return 'Tanggal tidak tersedia';
  }
  return new Intl.DateTimeFormat('id-ID', {
    dateStyle: 'long',
    timeStyle: 'short',
  }).format(date);
}

function App() {
  const [albums, setAlbums] = useState<PhotoAlbum[]>([]);
  const [photos, setPhotos] = useState<PhotoWithThumbnail[]>([]);
  const [photoPreview, setPhotoPreview] = useState<PhotoPreviewState | null>(
    null,
  );
  const [isPhotoPreviewClosing, setIsPhotoPreviewClosing] = useState(false);
  const [isPhotoPreviewInfoOpen, setIsPhotoPreviewInfoOpen] = useState(() => {
    try {
      return (
        window.localStorage.getItem(photoPreviewInfoStorageKey) !== 'false'
      );
    } catch {
      return true;
    }
  });
  const [previewDimensions, setPreviewDimensions] = useState<{
    photoId: number;
    width: number;
    height: number;
  } | null>(null);
  const [importProgress, setImportProgress] = useState<ImportProgress | null>(
    null,
  );
  const [selectedAlbumId, setSelectedAlbumId] = useState<number | null>(null);
  const [selectedPhotoIds, setSelectedPhotoIds] = useState<Set<number>>(
    () => new Set(),
  );
  const [isDeleteAllConfirmOpen, setIsDeleteAllConfirmOpen] = useState(false);
  const [isDeleteAllConfirmClosing, setIsDeleteAllConfirmClosing] =
    useState(false);
  const [isHoldingDelete, setIsHoldingDelete] = useState(false);
  const deleteHoldActive = useRef(false);
  const deleteHoldStartedAt = useRef(0);
  const deleteHoldProgress = useRef(0);
  const deleteHoldFrame = useRef<number | null>(null);
  const holdDeleteButton = useRef<HTMLButtonElement | null>(null);
  const holdDeleteSvg = useRef<SVGSVGElement | null>(null);
  const holdDeletePath = useRef<SVGPathElement | null>(null);
  const holdDeleteReverseStartedAt = useRef(0);
  const deleteConfirmCloseTimeout = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  const selectionAnchorId = useRef<number | null>(null);
  const photoPreviewLoadId = useRef(0);
  const photoPreviewCloseButton = useRef<HTMLButtonElement | null>(null);
  const photoPreviewStageRef = useRef<HTMLDivElement | null>(null);
  const photoPreviewWrapRef = useRef<HTMLDivElement | null>(null);
  const photoPreviewImageRef = useRef<HTMLImageElement | null>(null);
  const [photoZoom, setPhotoZoom] = useState<PhotoZoomState>(defaultPhotoZoom);
  const [isPanningPhoto, setIsPanningPhoto] = useState(false);
  const photoZoomRef = useRef<PhotoZoomState>(defaultPhotoZoom);
  const activeTouchPointersRef = useRef<Map<number, { x: number; y: number }>>(
    new Map(),
  );
  const pinchGestureRef = useRef<{
    distance: number;
    scale: number;
    x: number;
    y: number;
    midX: number;
    midY: number;
  } | null>(null);
  const panDragRef = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    startX: number;
    startY: number;
  } | null>(null);
  const [isShiftPressed, setIsShiftPressed] = useState(false);
  const [hoveredPhotoId, setHoveredPhotoId] = useState<number | null>(null);
  const [collapsedHierarchyNodes, setCollapsedHierarchyNodes] = useState<
    Set<string>
  >(() => new Set());
  const [selectedCity, setSelectedCity] = useState('Semua kota');
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [renamingAlbum, setRenamingAlbum] = useState<PhotoAlbum | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [renameError, setRenameError] = useState('');
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [isSettingsModalOpen, setIsSettingsModalOpen] = useState(false);
  const [isProfileMenuOpen, setIsProfileMenuOpen] = useState(false);
  const [profileMenuPosition, setProfileMenuPosition] =
    useState<ProfileMenuPosition | null>(null);
  const [albumSettings, setAlbumSettings] =
    useState<AlbumSettings>(defaultAlbumSettings);
  const [settingsDraft, setSettingsDraft] =
    useState<AlbumSettings>(defaultAlbumSettings);
  const [settingsError, setSettingsError] = useState('');
  const [formDepartureDate, setFormDepartureDate] = useState('');
  const [formReturnDate, setFormReturnDate] = useState('');
  const [formMemberCount, setFormMemberCount] = useState('1');
  const [formError, setFormError] = useState('');
  const [formValues, setFormValues] = useState({
    hierarchy: createAlbumHierarchy(defaultAlbumSettings.hierarchyLabels),
  });
  const contextMenuRef = useRef<HTMLDivElement | null>(null);
  const profileMenuAnchorRef = useRef<HTMLDivElement | null>(null);
  const profileMenuRef = useRef<HTMLDivElement | null>(null);
  const popupCloseCallbacks = useRef(
    new WeakMap<Element, { close: () => void; timer: number }>(),
  );

  const fadeOutPopup = (popup: Element | null, close: () => void) => {
    if (!popup) {
      close();
      return;
    }
    if (popup.classList.contains('is-closing')) {
      const pendingClose = popupCloseCallbacks.current.get(popup);
      if (pendingClose) {
        pendingClose.close = close;
      }
      return;
    }
    popup.classList.add('is-closing');
    const pendingClose = {
      close,
      timer: window.setTimeout(() => {
        const onClose = popupCloseCallbacks.current.get(popup)?.close;
        popupCloseCallbacks.current.delete(popup);
        onClose?.();
      }, deleteConfirmFadeDurationMs),
    };
    popupCloseCallbacks.current.set(popup, pendingClose);
  };

  const cancelPopupClose = (popup: Element) => {
    const pendingClose = popupCloseCallbacks.current.get(popup);
    if (pendingClose) {
      window.clearTimeout(pendingClose.timer);
      popupCloseCallbacks.current.delete(popup);
    }
  };

  const dismissContextMenu = (afterClose?: () => void) => {
    fadeOutPopup(contextMenuRef.current, () => {
      setContextMenu(null);
      afterClose?.();
    });
  };

  const reopenContextMenu = (nextMenu: ContextMenuState) => {
    const popup = contextMenuRef.current;
    if (popup) {
      cancelPopupClose(popup);
      popup.classList.remove('is-closing');
      popup.style.animation = 'none';
      popup.getBoundingClientRect();
      popup.style.animation = '';
    }
    setContextMenu(nextMenu);
  };

  const openProfileMenu = () => {
    const anchor = profileMenuAnchorRef.current;
    if (!anchor) {
      throw new Error('Tombol profil tidak tersedia.');
    }
    const bounds = anchor.getBoundingClientRect();
    setProfileMenuPosition({
      top: bounds.bottom + 8,
      left: Math.max(8, bounds.right - 190),
    });
    setIsProfileMenuOpen(true);
  };

  const selectedAlbum = albums.find((album) => album.id === selectedAlbumId);
  const shiftPreviewPhotoIds = new Set<number>();
  if (isShiftPressed && hoveredPhotoId !== null) {
    const anchorIndex = photos.findIndex(
      (photo) => photo.id === selectionAnchorId.current,
    );
    const hoveredIndex = photos.findIndex(
      (photo) => photo.id === hoveredPhotoId,
    );
    if (hoveredIndex !== -1 && anchorIndex === -1) {
      const hoveredPhoto = photos[hoveredIndex];
      if (!selectedPhotoIds.has(hoveredPhoto.id)) {
        shiftPreviewPhotoIds.add(hoveredPhoto.id);
      }
    } else if (anchorIndex !== -1 && hoveredIndex !== -1) {
      for (
        let index = Math.min(anchorIndex, hoveredIndex);
        index <= Math.max(anchorIndex, hoveredIndex);
        index += 1
      ) {
        const photo = photos[index];
        if (!selectedPhotoIds.has(photo.id)) {
          shiftPreviewPhotoIds.add(photo.id);
        }
      }
    }
  }
  const albumHierarchyTree = createAlbumHierarchyTree(albums);

  const openCreateModal = () => {
    setFormValues({
      hierarchy: createAlbumHierarchy(albumSettings.hierarchyLabels),
    });
    setFormDepartureDate('');
    setFormReturnDate('');
    setFormMemberCount('1');
    setFormError('');
    setIsCreateModalOpen(true);
  };

  const loadPhotos = async (albumId: number) => {
    const savedPhotos = await window.electronAPI.getPhotos(albumId);
    const withThumbnails = await Promise.all(
      savedPhotos.map(async (photo): Promise<PhotoWithThumbnail | null> => {
        try {
          return {
            ...photo,
            thumbnail: await window.electronAPI.readPhoto(
              photo.thumbnail_path ?? photo.storage_path,
            ),
          };
        } catch (thumbnailError) {
          if (photo.thumbnail_path) {
            try {
              return {
                ...photo,
                thumbnail: await window.electronAPI.readPhoto(
                  photo.storage_path,
                ),
              };
            } catch (originalError) {
              console.error(
                `Unable to load photo "${photo.filename}".`,
                originalError,
              );
              return null;
            }
          }

          console.error(
            `Unable to load photo "${photo.filename}".`,
            thumbnailError,
          );
          return null;
        }
      }),
    );
    setPhotos(
      withThumbnails.filter(
        (photo): photo is PhotoWithThumbnail => photo !== null,
      ),
    );
  };

  useEffect(() => {
    const unsubscribe = window.electronAPI.onImportProgress(setImportProgress);

    window.electronAPI
      .getAlbums()
      .then((savedAlbums) => {
        setAlbums(savedAlbums);
        if (savedAlbums.length > 0) {
          setSelectedAlbumId(savedAlbums[0].id);
        }
      })
      .catch((error: unknown) => {
        console.error('Failed to load albums.', error);
      });

    return unsubscribe;
  }, []);

  useEffect(() => {
    window.electronAPI
      .getAlbumSettings()
      .then((savedSettings) => {
        setAlbumSettings(savedSettings);
        setSettingsDraft(savedSettings);
      })
      .catch((error: unknown) => {
        console.error('Failed to load album settings.', error);
      });
  }, []);

  useEffect(() => {
    if (selectedAlbumId === null) {
      closePhotoPreview();
      setPhotos([]);
      setSelectedPhotoIds(new Set());
      selectionAnchorId.current = null;
      return;
    }

    setSelectedPhotoIds(new Set());
    selectionAnchorId.current = null;
    closePhotoPreview();
    loadPhotos(selectedAlbumId).catch((error: unknown) => {
      console.error('Failed to load photos for the selected album.', error);
      setPhotos([]);
    });
  }, [selectedAlbumId]);

  useEffect(() => {
    if (
      photoPreview &&
      !photos.some((photo) => photo.id === photoPreview.photo.id)
    ) {
      closePhotoPreview();
    }
  }, [photos, photoPreview]);

  const togglePhotoPreviewInfo = () => {
    setIsPhotoPreviewInfoOpen((current) => {
      const next = !current;
      try {
        window.localStorage.setItem(photoPreviewInfoStorageKey, String(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  };

  const updatePhotoZoom = (next: PhotoZoomState) => {
    photoZoomRef.current = next;
    setPhotoZoom(next);
  };

  const resetPhotoZoom = () => {
    panDragRef.current = null;
    pinchGestureRef.current = null;
    activeTouchPointersRef.current.clear();
    setIsPanningPhoto(false);
    updatePhotoZoom(defaultPhotoZoom);
  };

  const clampPhotoZoomPan = (scale: number, x: number, y: number) => {
    const stage = photoPreviewStageRef.current;
    const wrap = photoPreviewWrapRef.current;
    const image = photoPreviewImageRef.current;
    if (!stage || !wrap || !image || scale <= minPhotoZoom) {
      return { x: 0, y: 0 };
    }
    const baseWidth = image.offsetWidth;
    const baseHeight = image.offsetHeight;
    if (baseWidth === 0 || baseHeight === 0) {
      return { x: 0, y: 0 };
    }

    const stageRect = stage.getBoundingClientRect();
    const wrapRect = wrap.getBoundingClientRect();
    const offsetX =
      wrapRect.left +
      wrapRect.width / 2 -
      (stageRect.left + stageRect.width / 2);
    const offsetY =
      wrapRect.top +
      wrapRect.height / 2 -
      (stageRect.top + stageRect.height / 2);

    const scaledWidth = baseWidth * scale;
    const scaledHeight = baseHeight * scale;

    let nextX = 0;
    if (scaledWidth > stageRect.width) {
      const halfOverflowX = (scaledWidth - stageRect.width) / 2;
      nextX = Math.max(
        -halfOverflowX - offsetX,
        Math.min(halfOverflowX - offsetX, x),
      );
    }

    let nextY = 0;
    if (scaledHeight > stageRect.height) {
      const halfOverflowY = (scaledHeight - stageRect.height) / 2;
      nextY = Math.max(
        -halfOverflowY - offsetY,
        Math.min(halfOverflowY - offsetY, y),
      );
    }

    return { x: nextX, y: nextY };
  };

  const zoomPhotoAtPoint = (
    targetScale: number,
    clientX: number,
    clientY: number,
    isAnimating: boolean,
  ) => {
    const current = photoZoomRef.current;
    const clampedScale = Math.min(
      maxPhotoZoom,
      Math.max(minPhotoZoom, targetScale),
    );
    if (
      clampedScale <= minPhotoZoom ||
      (clampedScale < 1.02 && targetScale < current.scale)
    ) {
      updatePhotoZoom({
        scale: minPhotoZoom,
        x: 0,
        y: 0,
        isAnimating,
      });
      return;
    }

    const wrap = photoPreviewWrapRef.current;
    if (!wrap) {
      updatePhotoZoom({
        scale: clampedScale,
        x: 0,
        y: 0,
        isAnimating,
      });
      return;
    }

    const wrapRect = wrap.getBoundingClientRect();
    const pointX = clientX - (wrapRect.left + wrapRect.width / 2);
    const pointY = clientY - (wrapRect.top + wrapRect.height / 2);
    const imageX = (pointX - current.x) / current.scale;
    const imageY = (pointY - current.y) / current.scale;
    const rawX = pointX - imageX * clampedScale;
    const rawY = pointY - imageY * clampedScale;
    const clampedPan = clampPhotoZoomPan(clampedScale, rawX, rawY);

    updatePhotoZoom({
      scale: clampedScale,
      x: clampedPan.x,
      y: clampedPan.y,
      isAnimating,
    });
  };

  useEffect(() => {
    resetPhotoZoom();
    if (!photoPreview) {
      return;
    }
    photoPreviewCloseButton.current?.focus();

    const stage = photoPreviewStageRef.current;
    if (!stage) {
      return;
    }

    const handleWheel = (event: WheelEvent) => {
      event.preventDefault();

      if (event.ctrlKey) {
        let deltaY = event.deltaY;
        if (event.deltaMode === 1) {
          deltaY *= 16;
        } else if (event.deltaMode === 2) {
          deltaY *= 100;
        }
        const clampedDelta = Math.max(-40, Math.min(40, deltaY));
        const factor = Math.exp(-clampedDelta * 0.01);
        zoomPhotoAtPoint(
          photoZoomRef.current.scale * factor,
          event.clientX,
          event.clientY,
          false,
        );
        return;
      }

      const current = photoZoomRef.current;
      if (current.scale <= minPhotoZoom) {
        return;
      }
      const deltaUnit = event.deltaMode === 1 ? 16 : 1;
      const clampedPan = clampPhotoZoomPan(
        current.scale,
        current.x - event.deltaX * deltaUnit,
        current.y - event.deltaY * deltaUnit,
      );
      updatePhotoZoom({
        ...current,
        x: clampedPan.x,
        y: clampedPan.y,
        isAnimating: false,
      });
    };

    stage.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      stage.removeEventListener('wheel', handleWheel);
    };
  }, [photoPreview?.photo.id]);

  const handlePreviewImageDoubleClick = (
    event: ReactMouseEvent<HTMLImageElement>,
  ) => {
    event.stopPropagation();
    if (photoZoomRef.current.scale > 1.01) {
      updatePhotoZoom({
        scale: minPhotoZoom,
        x: 0,
        y: 0,
        isAnimating: true,
      });
      return;
    }
    zoomPhotoAtPoint(doubleClickPhotoZoom, event.clientX, event.clientY, true);
  };

  const handlePreviewImagePointerDown = (
    event: ReactPointerEvent<HTMLImageElement>,
  ) => {
    if (event.pointerType !== 'touch' && event.button !== 0) {
      return;
    }
    if (
      event.pointerType === 'touch' &&
      activeTouchPointersRef.current.size >= 1
    ) {
      return;
    }
    if (photoZoomRef.current.scale <= minPhotoZoom) {
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    panDragRef.current = {
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startX: photoZoomRef.current.x,
      startY: photoZoomRef.current.y,
    };
    setIsPanningPhoto(true);
  };

  const handlePreviewWrapPointerDown = (
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (event.pointerType !== 'touch') {
      return;
    }
    activeTouchPointersRef.current.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
    });
    if (activeTouchPointersRef.current.size === 2) {
      panDragRef.current = null;
      setIsPanningPhoto(false);
      const [first, second] = Array.from(
        activeTouchPointersRef.current.values(),
      );
      const distance = Math.hypot(second.x - first.x, second.y - first.y);
      if (distance > 0) {
        pinchGestureRef.current = {
          distance,
          scale: photoZoomRef.current.scale,
          x: photoZoomRef.current.x,
          y: photoZoomRef.current.y,
          midX: (first.x + second.x) / 2,
          midY: (first.y + second.y) / 2,
        };
      }
    }
  };

  const handlePreviewWrapPointerMove = (
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (
      event.pointerType === 'touch' &&
      activeTouchPointersRef.current.has(event.pointerId)
    ) {
      activeTouchPointersRef.current.set(event.pointerId, {
        x: event.clientX,
        y: event.clientY,
      });

      if (
        activeTouchPointersRef.current.size === 2 &&
        pinchGestureRef.current
      ) {
        const [first, second] = Array.from(
          activeTouchPointersRef.current.values(),
        );
        const distance = Math.hypot(second.x - first.x, second.y - first.y);
        const midX = (first.x + second.x) / 2;
        const midY = (first.y + second.y) / 2;
        const ratio = distance / pinchGestureRef.current.distance;
        const nextScale = Math.min(
          maxPhotoZoom,
          Math.max(minPhotoZoom, pinchGestureRef.current.scale * ratio),
        );

        if (nextScale <= minPhotoZoom || (nextScale < 1.02 && ratio < 1)) {
          updatePhotoZoom({
            scale: minPhotoZoom,
            x: 0,
            y: 0,
            isAnimating: false,
          });
          return;
        }

        const wrap = photoPreviewWrapRef.current;
        if (!wrap) {
          return;
        }
        const wrapRect = wrap.getBoundingClientRect();
        const wrapCenterX = wrapRect.left + wrapRect.width / 2;
        const wrapCenterY = wrapRect.top + wrapRect.height / 2;
        const startPointX = pinchGestureRef.current.midX - wrapCenterX;
        const startPointY = pinchGestureRef.current.midY - wrapCenterY;
        const currentPointX = midX - wrapCenterX;
        const currentPointY = midY - wrapCenterY;
        const imageX =
          (startPointX - pinchGestureRef.current.x) /
          pinchGestureRef.current.scale;
        const imageY =
          (startPointY - pinchGestureRef.current.y) /
          pinchGestureRef.current.scale;
        const rawX = currentPointX - imageX * nextScale;
        const rawY = currentPointY - imageY * nextScale;
        const clampedPan = clampPhotoZoomPan(nextScale, rawX, rawY);

        updatePhotoZoom({
          scale: nextScale,
          x: clampedPan.x,
          y: clampedPan.y,
          isAnimating: false,
        });
        return;
      }
    }

    if (
      panDragRef.current &&
      panDragRef.current.pointerId === event.pointerId
    ) {
      const dx = event.clientX - panDragRef.current.startClientX;
      const dy = event.clientY - panDragRef.current.startClientY;
      const clampedPan = clampPhotoZoomPan(
        photoZoomRef.current.scale,
        panDragRef.current.startX + dx,
        panDragRef.current.startY + dy,
      );
      updatePhotoZoom({
        ...photoZoomRef.current,
        x: clampedPan.x,
        y: clampedPan.y,
        isAnimating: false,
      });
    }
  };

  const handlePreviewWrapPointerEnd = (
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (event.pointerType === 'touch') {
      activeTouchPointersRef.current.delete(event.pointerId);
      if (activeTouchPointersRef.current.size < 2) {
        pinchGestureRef.current = null;
      }
    }
    if (
      panDragRef.current &&
      panDragRef.current.pointerId === event.pointerId
    ) {
      panDragRef.current = null;
      setIsPanningPhoto(false);
    }
  };

  const togglePhotoSelection = (photoId: number, updateAnchor = true) => {
    if (updateAnchor) {
      selectionAnchorId.current = photoId;
    }
    setSelectedPhotoIds((current) => {
      const next = new Set(current);
      if (next.has(photoId)) {
        next.delete(photoId);
      } else {
        next.add(photoId);
      }
      return next;
    });
  };

  const selectPhoto = (photoId: number) => {
    selectionAnchorId.current = photoId;
    setSelectedPhotoIds((current) => new Set(current).add(photoId));
  };

  const selectPhotoRange = (photoId: number) => {
    const anchorIndex = photos.findIndex(
      (photo) => photo.id === selectionAnchorId.current,
    );
    const targetIndex = photos.findIndex((photo) => photo.id === photoId);
    if (anchorIndex === -1 || targetIndex === -1) {
      selectPhoto(photoId);
      return;
    }

    const start = Math.min(anchorIndex, targetIndex);
    const end = Math.max(anchorIndex, targetIndex);
    setSelectedPhotoIds((current) => {
      const next = new Set(current);
      for (const photo of photos.slice(start, end + 1)) {
        next.add(photo.id);
      }
      return next;
    });
  };

  const openPhotoPreview = (photo: PhotoWithThumbnail) => {
    const loadId = ++photoPreviewLoadId.current;
    const isNavigating = photoPreview !== null;
    if (!isNavigating) {
      setPreviewDimensions(null);
      setPhotoPreview({ photo, imageSrc: photo.thumbnail });
    }
    window.electronAPI.setPhotoPreviewActive(true);
    if (photo.mime_type === 'image/heic') {
      if (isNavigating) {
        setPreviewDimensions(null);
        setPhotoPreview({ photo, imageSrc: photo.thumbnail });
      }
      return;
    }
    window.electronAPI
      .readPhoto(photo.storage_path)
      .then(async (imageSrc) => {
        const image = new Image();
        image.src = imageSrc;
        await image.decode();
        if (photoPreviewLoadId.current === loadId) {
          setPreviewDimensions(null);
          setPhotoPreview({ photo, imageSrc });
        }
      })
      .catch((error: unknown) => {
        console.error(
          `Failed to load original photo "${photo.filename}".`,
          error,
        );
        if (photoPreviewLoadId.current === loadId) {
          setPhotoPreview({ photo, imageSrc: photo.thumbnail });
        }
      });
  };

  const closePhotoPreview = () => {
    if (!photoPreview || isPhotoPreviewClosing) {
      return;
    }
    photoPreviewLoadId.current += 1;
    setIsPhotoPreviewClosing(true);
  };

  const finishClosingPhotoPreview = () => {
    setPhotoPreview(null);
    setIsPhotoPreviewClosing(false);
    window.electronAPI.setPhotoPreviewActive(false);
  };

  const navigatePhotoPreview = (offset: number) => {
    if (!photoPreview) {
      return;
    }
    const currentIndex = photos.findIndex(
      (photo) => photo.id === photoPreview.photo.id,
    );
    const nextPhoto = photos[currentIndex + offset];
    if (nextPhoto) {
      openPhotoPreview(nextPhoto);
    }
  };

  const handlePhotoClick = (
    event: ReactMouseEvent<HTMLElement>,
    photoId: number,
  ) => {
    if (event.shiftKey) {
      selectPhotoRange(photoId);
    } else if (event.metaKey || event.ctrlKey || selectedPhotoIds.size > 0) {
      togglePhotoSelection(photoId);
    } else {
      const photo = photos.find((item) => item.id === photoId);
      if (photo) {
        openPhotoPreview(photo);
      }
    }
  };

  const clearPhotoSelection = () => {
    selectionAnchorId.current = null;
    setSelectedPhotoIds(new Set());
  };

  useEffect(() => {
    if (!contextMenu) {
      return;
    }

    const dismissMenu = () => {
      fadeOutPopup(contextMenuRef.current, () => setContextMenu(null));
    };
    const dismissOnOutsideClick = (event: globalThis.MouseEvent) => {
      if (event.button === 2) {
        return;
      }
      if (
        event.target instanceof Element &&
        event.target.closest('[data-context-menu]')
      ) {
        return;
      }
      fadeOutPopup(contextMenuRef.current, () => setContextMenu(null));
    };
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        fadeOutPopup(contextMenuRef.current, () => setContextMenu(null));
      }
    };

    document.addEventListener('mousedown', dismissOnOutsideClick);
    document.addEventListener('keydown', dismissOnEscape);
    window.addEventListener('blur', dismissMenu);
    window.addEventListener('resize', dismissMenu);
    return () => {
      document.removeEventListener('mousedown', dismissOnOutsideClick);
      document.removeEventListener('keydown', dismissOnEscape);
      window.removeEventListener('blur', dismissMenu);
      window.removeEventListener('resize', dismissMenu);
    };
  }, [contextMenu]);

  useEffect(() => {
    if (!isProfileMenuOpen) {
      return;
    }

    const dismissProfileMenu = (event: globalThis.MouseEvent) => {
      if (
        event.target instanceof Node &&
        (profileMenuAnchorRef.current?.contains(event.target) ||
          profileMenuRef.current?.contains(event.target))
      ) {
        return;
      }
      fadeOutPopup(profileMenuRef.current, () => setIsProfileMenuOpen(false));
    };
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        fadeOutPopup(profileMenuRef.current, () => setIsProfileMenuOpen(false));
      }
    };

    document.addEventListener('mousedown', dismissProfileMenu);
    document.addEventListener('keydown', dismissOnEscape);
    return () => {
      document.removeEventListener('mousedown', dismissProfileMenu);
      document.removeEventListener('keydown', dismissOnEscape);
    };
  }, [isProfileMenuOpen]);

  useEffect(() => {
    const updateShiftState = (event: KeyboardEvent) => {
      setIsShiftPressed(event.shiftKey);
    };
    const clearShiftState = () => setIsShiftPressed(false);

    window.addEventListener('keydown', updateShiftState);
    window.addEventListener('keyup', updateShiftState);
    window.addEventListener('blur', clearShiftState);
    return () => {
      window.removeEventListener('keydown', updateShiftState);
      window.removeEventListener('keyup', updateShiftState);
      window.removeEventListener('blur', clearShiftState);
    };
  }, []);

  function openContextMenu(
    event: ReactMouseEvent<HTMLElement>,
    target: 'album',
    item: PhotoAlbum,
  ): void;
  function openContextMenu(
    event: ReactMouseEvent<HTMLElement>,
    target: 'photo',
    item: PhotoWithThumbnail,
  ): void;
  function openContextMenu(
    event: ReactMouseEvent<HTMLElement>,
    target: ContextMenuState['kind'],
    item: PhotoAlbum | PhotoWithThumbnail,
  ) {
    event.preventDefault();
    event.stopPropagation();
    const menuWidth = 200;
    const menuHeight = target === 'album' ? 104 : 90;
    const position = {
      x: Math.max(
        8,
        Math.min(event.clientX, window.innerWidth - menuWidth - 8),
      ),
      y: Math.max(
        8,
        Math.min(event.clientY, window.innerHeight - menuHeight - 8),
      ),
    };

    if (target === 'album' && !('thumbnail' in item)) {
      const nextMenu = { kind: 'album' as const, album: item, ...position };
      if (contextMenuRef.current) {
        reopenContextMenu(nextMenu);
      } else {
        setContextMenu(nextMenu);
      }
    } else if (target === 'photo' && 'thumbnail' in item) {
      const nextMenu = { kind: 'photo' as const, photo: item, ...position };
      if (contextMenuRef.current) {
        reopenContextMenu(nextMenu);
      } else {
        setContextMenu(nextMenu);
      }
    }
  }

  const createAlbum = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const popup = event.currentTarget.closest('[data-animated-popup]');
    const hierarchy = formValues.hierarchy.map((level) => ({
      label: level.label.trim(),
      value: level.value.trim(),
    }));
    hierarchy[0].label = 'Tahun';
    hierarchy[0].value = formDepartureDate.slice(0, 4);
    if (!formDepartureDate) {
      setFormError('Pilih tanggal keberangkatan album.');
      return;
    }
    if (!formReturnDate || formReturnDate < formDepartureDate) {
      setFormError(
        'Tanggal kepulangan harus sama atau setelah tanggal keberangkatan.',
      );
      return;
    }
    const memberCount = Number(formMemberCount);
    if (!Number.isInteger(memberCount) || memberCount < 1) {
      setFormError('Jumlah anggota harus berupa bilangan bulat minimal 1.');
      return;
    }
    if (albumSettings.nameByDepartureDate) {
      hierarchy[hierarchy.length - 1].value =
        formatDepartureDate(formDepartureDate);
    }
    if (
      hierarchy.length < 2 ||
      hierarchy.some(
        (level, index) =>
          !level.label ||
          (!level.value &&
            !(
              albumSettings.nameByDepartureDate &&
              index === hierarchy.length - 1
            )),
      )
    ) {
      setFormError('Isi semua nilai level dan tanggal keberangkatan.');
      return;
    }

    try {
      const album = await window.electronAPI.createAlbum({
        hierarchy,
        departureDate: formDepartureDate,
        returnDate: formReturnDate,
        memberCount,
      });
      setAlbums((current) => [...current, album]);
      setSelectedAlbumId(album.id);
      setCollapsedHierarchyNodes((current) => {
        const next = new Set(current);
        album.hierarchy.forEach((_, index) => {
          next.delete(
            JSON.stringify({
              path: album.hierarchy.slice(0, index + 1),
              departureDate:
                index === album.hierarchy.length - 1 ? album.start_date : '',
            }),
          );
        });
        return next;
      });
      setFormValues({
        hierarchy: createAlbumHierarchy(albumSettings.hierarchyLabels),
      });
      setFormDepartureDate('');
      setFormReturnDate('');
      setFormMemberCount('1');
      fadeOutPopup(popup, () => setIsCreateModalOpen(false));
      setFormError('');
    } catch (error) {
      setFormError(
        error instanceof Error
          ? error.message
          : 'Album gagal dibuat. Coba lagi.',
      );
    }
  };

  const saveAlbumSettings = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const popup = event.currentTarget.closest('[data-animated-popup]');
    try {
      const savedSettings =
        await window.electronAPI.saveAlbumSettings(settingsDraft);
      setAlbumSettings(savedSettings);
      setSettingsDraft(savedSettings);
      fadeOutPopup(popup, () => setIsSettingsModalOpen(false));
      setSettingsError('');
    } catch (error) {
      setSettingsError(
        error instanceof Error
          ? error.message
          : 'Pengaturan album gagal disimpan.',
      );
    }
  };

  const renameAlbum = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const popup = event.currentTarget.closest('[data-animated-popup]');
    if (!renamingAlbum) {
      return;
    }

    try {
      const updatedAlbum = await window.electronAPI.renameAlbum(
        renamingAlbum.id,
        renameValue,
      );
      setAlbums((current) =>
        current.map((album) =>
          album.id === updatedAlbum.id ? updatedAlbum : album,
        ),
      );
      fadeOutPopup(popup, () => setRenamingAlbum(null));
      setRenameError('');
    } catch (error) {
      setRenameError(
        error instanceof Error ? error.message : 'Nama album gagal diubah.',
      );
    }
  };

  const deleteAlbum = async (album: PhotoAlbum) => {
    if (album.photo_count > 0) {
      return;
    }
    if (!window.confirm(`Hapus album "${album.group_name}"?`)) {
      return;
    }

    try {
      await window.electronAPI.deleteAlbum(album.id);
      setAlbums((current) => current.filter((item) => item.id !== album.id));
      setSelectedAlbumId((current) => {
        if (current !== album.id) {
          return current;
        }
        return albums.find((item) => item.id !== album.id)?.id ?? null;
      });
    } catch (error) {
      window.alert(
        error instanceof Error ? error.message : 'Album gagal dihapus.',
      );
    }
  };

  const deletePhoto = async (photo: PhotoWithThumbnail) => {
    if (
      !window.confirm(
        `Hapus "${photo.filename}" dari Kilas? Foto asli tidak akan dihapus.`,
      )
    ) {
      return;
    }

    try {
      await window.electronAPI.deletePhoto(photo.id);
      setPhotos((current) => current.filter((item) => item.id !== photo.id));
      setSelectedPhotoIds((current) => {
        const next = new Set(current);
        next.delete(photo.id);
        return next;
      });
      setAlbums((current) =>
        current.map((album) =>
          album.id === photo.album_id
            ? {
                ...album,
                photo_count: Math.max(0, album.photo_count - 1),
              }
            : album,
        ),
      );
    } catch (error) {
      window.alert(
        error instanceof Error ? error.message : 'Foto gagal dihapus.',
      );
    }
  };

  const deleteSelectedPhotos = async (confirmedAll = false) => {
    const selectedPhotos = photos.filter((photo) =>
      selectedPhotoIds.has(photo.id),
    );
    if (selectedPhotos.length === 0) {
      clearPhotoSelection();
      return;
    }

    const isDeletingAllPhotos =
      selectedPhotos.length === photos.length &&
      selectedPhotoIds.size === photos.length &&
      photos.every((photo) => selectedPhotoIds.has(photo.id));

    if (isDeletingAllPhotos && !confirmedAll) {
      if (deleteConfirmCloseTimeout.current !== null) {
        clearTimeout(deleteConfirmCloseTimeout.current);
        deleteConfirmCloseTimeout.current = null;
      }
      setIsDeleteAllConfirmClosing(false);
      setIsDeleteAllConfirmOpen(true);
      return;
    }
    if (confirmedAll && !isDeletingAllPhotos) {
      return;
    }
    if (
      !isDeletingAllPhotos &&
      !window.confirm(
        `Hapus ${selectedPhotos.length} foto terpilih dari Kilas? Foto asli tidak akan dihapus.`,
      )
    ) {
      return;
    }

    const results = await Promise.allSettled(
      selectedPhotos.map((photo) => window.electronAPI.deletePhoto(photo.id)),
    );
    const deletedPhotos = selectedPhotos.filter(
      (_, index) => results[index].status === 'fulfilled',
    );
    const failedCount = selectedPhotos.length - deletedPhotos.length;

    setPhotos((current) =>
      current.filter(
        (photo) => !deletedPhotos.some((deleted) => deleted.id === photo.id),
      ),
    );
    setAlbums((current) =>
      current.map((album) => ({
        ...album,
        photo_count: Math.max(
          0,
          album.photo_count -
            deletedPhotos.filter((photo) => photo.album_id === album.id).length,
        ),
      })),
    );
    setSelectedPhotoIds(
      new Set(
        selectedPhotos
          .filter((_, index) => results[index].status === 'rejected')
          .map((photo) => photo.id),
      ),
    );
    selectionAnchorId.current = null;

    if (failedCount > 0) {
      window.alert(
        `${deletedPhotos.length} foto berhasil dihapus, ${failedCount} foto gagal dihapus.`,
      );
    }
  };

  const cancelDeleteHold = () => {
    if (!deleteHoldActive.current) {
      return;
    }
    deleteHoldActive.current = false;
    setIsHoldingDelete(false);
    if (deleteHoldFrame.current !== null) {
      cancelAnimationFrame(deleteHoldFrame.current);
    }

    const progressAtRelease = deleteHoldProgress.current;
    const returnStartedAt = performance.now();
    holdDeleteReverseStartedAt.current = returnStartedAt;
    const returnProgress = (now: number) => {
      const elapsed = now - holdDeleteReverseStartedAt.current;
      const duration = 260;
      const amount = Math.min(elapsed / duration, 1);
      const easedAmount = 1 - (1 - amount) ** 3;
      deleteHoldProgress.current = progressAtRelease * (1 - easedAmount);
      if (holdDeletePath.current) {
        holdDeletePath.current.style.strokeDashoffset = String(
          1 - deleteHoldProgress.current,
        );
      }

      if (amount < 1) {
        deleteHoldFrame.current = requestAnimationFrame(returnProgress);
      } else {
        deleteHoldProgress.current = 0;
        deleteHoldFrame.current = null;
        if (holdDeletePath.current) {
          holdDeletePath.current.style.strokeDashoffset = '1';
        }
      }
    };

    deleteHoldFrame.current = requestAnimationFrame(returnProgress);
  };

  const closeDeleteAllConfirm = () => {
    cancelDeleteHold();
    if (
      isDeleteAllConfirmClosing ||
      deleteConfirmCloseTimeout.current !== null
    ) {
      return;
    }
    setIsDeleteAllConfirmClosing(true);
    deleteConfirmCloseTimeout.current = setTimeout(() => {
      deleteConfirmCloseTimeout.current = null;
      setIsDeleteAllConfirmOpen(false);
      setIsDeleteAllConfirmClosing(false);
    }, deleteConfirmFadeDurationMs);
  };

  const startDeleteHold = () => {
    if (deleteHoldActive.current) {
      return;
    }

    if (deleteHoldFrame.current !== null) {
      cancelAnimationFrame(deleteHoldFrame.current);
      deleteHoldFrame.current = null;
    }

    const buttonBounds = holdDeleteButton.current?.getBoundingClientRect();
    const svg = holdDeleteSvg.current;
    const path = holdDeletePath.current;
    if (!buttonBounds || !svg || !path) {
      return;
    }

    const width = buttonBounds.width;
    const height = buttonBounds.height;
    const radius = Math.min(9, (height - 2) / 2, (width - 2) / 2);
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    path.setAttribute(
      'd',
      [
        `M ${width / 2} 1`,
        `H ${width - radius - 1}`,
        `Q ${width - 1} 1 ${width - 1} ${radius + 1}`,
        `V ${height - radius - 1}`,
        `Q ${width - 1} ${height - 1} ${width - radius - 1} ${height - 1}`,
        `H ${radius + 1}`,
        `Q 1 ${height - 1} 1 ${height - radius - 1}`,
        `V ${radius + 1}`,
        `Q 1 1 ${radius + 1} 1`,
        `H ${width / 2}`,
      ].join(' '),
    );
    path.style.strokeDashoffset = '1';
    deleteHoldProgress.current = 0;
    deleteHoldStartedAt.current = performance.now();
    deleteHoldActive.current = true;
    setIsHoldingDelete(true);

    const updateHoldProgress = (now: number) => {
      const elapsed = now - deleteHoldStartedAt.current;
      const amount = Math.min(elapsed / deleteHoldDurationMs, 1);
      const finalSegmentProgress = (amount - 0.9) / 0.1;
      const easedAmount =
        amount <= 0.9
          ? amount
          : 0.9 +
            0.1 *
              (finalSegmentProgress +
                finalSegmentProgress ** 2 -
                finalSegmentProgress ** 3);
      deleteHoldProgress.current = easedAmount;
      if (holdDeletePath.current) {
        holdDeletePath.current.style.strokeDashoffset = String(1 - easedAmount);
      }

      if (amount < 1) {
        deleteHoldFrame.current = requestAnimationFrame(updateHoldProgress);
        return;
      }

      deleteHoldFrame.current = null;
      deleteHoldActive.current = false;
      setIsHoldingDelete(false);
      closeDeleteAllConfirm();
      void deleteSelectedPhotos(true);
    };

    deleteHoldFrame.current = requestAnimationFrame(updateHoldProgress);
  };

  useEffect(() => {
    const handleSelectionShortcut = (event: KeyboardEvent) => {
      const target = event.target;
      const isEditingText =
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          target.closest('input, textarea, select, [contenteditable="true"]'));

      if (
        (event.metaKey || event.ctrlKey) &&
        event.key.toLowerCase() === 'a' &&
        !isEditingText &&
        !contextMenu &&
        !renamingAlbum &&
        !isCreateModalOpen &&
        !isDeleteAllConfirmOpen
      ) {
        if (photos.length === 0) {
          return;
        }
        event.preventDefault();
        selectionAnchorId.current = photos[0].id;
        setSelectedPhotoIds(new Set(photos.map((photo) => photo.id)));
        if (photoPreview) {
          closePhotoPreview();
        }
        return;
      }

      if (photoPreview) {
        if (event.key === 'Escape') {
          event.preventDefault();
          closePhotoPreview();
        } else if (event.key === 'ArrowRight') {
          event.preventDefault();
          navigatePhotoPreview(1);
        } else if (event.key === 'ArrowLeft') {
          event.preventDefault();
          navigatePhotoPreview(-1);
        }
        return;
      }

      if (event.key === 'Escape') {
        if (isDeleteAllConfirmOpen) {
          event.preventDefault();
          closeDeleteAllConfirm();
          return;
        }
        if (!contextMenu) {
          clearPhotoSelection();
        }
        return;
      }

      if (
        (event.key !== 'Delete' && event.key !== 'Backspace') ||
        selectedPhotoIds.size === 0
      ) {
        return;
      }
      if (isEditingText) {
        return;
      }

      event.preventDefault();
      void deleteSelectedPhotos();
    };

    document.addEventListener('keydown', handleSelectionShortcut);
    return () =>
      document.removeEventListener('keydown', handleSelectionShortcut);
  }, [
    selectedPhotoIds,
    photos,
    contextMenu,
    renamingAlbum,
    isCreateModalOpen,
    isDeleteAllConfirmOpen,
    photoPreview,
  ]);

  useEffect(
    () => () => {
      if (deleteHoldFrame.current !== null) {
        cancelAnimationFrame(deleteHoldFrame.current);
      }
      if (deleteConfirmCloseTimeout.current !== null) {
        clearTimeout(deleteConfirmCloseTimeout.current);
      }
    },
    [],
  );

  const toggleHierarchyNode = (nodeKey: string) => {
    setCollapsedHierarchyNodes((current) => {
      const next = new Set(current);
      if (next.has(nodeKey)) {
        next.delete(nodeKey);
      } else {
        next.add(nodeKey);
      }
      return next;
    });
  };

  const updateHierarchyLevel = (
    index: number,
    field: keyof AlbumHierarchyLevel,
    value: string,
  ) => {
    setFormValues((current) => ({
      hierarchy: current.hierarchy.map((level, levelIndex) =>
        levelIndex === index ? { ...level, [field]: value } : level,
      ),
    }));
  };

  const albumHierarchyNodes = (
    nodes: AlbumHierarchyNode[],
    depth = 0,
  ): ReactNode =>
    nodes.map((node) => {
      const album = node.album;
      const albumButton = album ? (
        <button
          className={`tree-group${selectedAlbumId === album.id ? ' is-selected' : ''}`}
          type="button"
          aria-pressed={selectedAlbumId === album.id}
          key={album.id}
          onClick={() => setSelectedAlbumId(album.id)}
          onContextMenu={(event) => openContextMenu(event, 'album', album)}
        >
          <span>{node.value}</span>
        </button>
      ) : null;

      const isExpanded = !collapsedHierarchyNodes.has(node.key);
      return (
        <div className={`tree-branch tree-depth-${depth}`} key={node.key}>
          {albumButton}
          {node.children.length > 0 && (
            <>
              <button
                className={`tree-parent tree-parent-depth-${depth}`}
                type="button"
                aria-expanded={isExpanded}
                onClick={() => toggleHierarchyNode(node.key)}
              >
                <span
                  className={`tree-chevron${isExpanded ? ' is-expanded' : ''}`}
                  aria-hidden="true"
                >
                  ⌄
                </span>
                <span>{node.value}</span>
              </button>
              {isExpanded && albumHierarchyNodes(node.children, depth + 1)}
            </>
          )}
        </div>
      );
    });

  const uploadToSelectedAlbum = async () => {
    if (!selectedAlbum) {
      return;
    }

    const filePaths = await window.electronAPI.selectPhotos();
    if (filePaths.length === 0) {
      return;
    }

    try {
      await window.electronAPI.importPhotos(filePaths, selectedAlbum.id);
      await loadPhotos(selectedAlbum.id);
      setAlbums(await window.electronAPI.getAlbums());
    } catch (error) {
      console.error('Failed to upload photos to the selected album.', error);
      window.alert(
        error instanceof Error ? error.message : 'Upload foto gagal.',
      );
    }
  };

  return (
    <div
      className={
        window.electronAPI.isMacOS ? 'app-shell app-shell--macos' : 'app-shell'
      }
    >
      <aside className="sidebar">
        <div className="brand">Kilas</div>

        <div className="sidebar-section-heading">
          <span>Album</span>
          <button
            className="icon-button add-album-button"
            type="button"
            aria-label="Buat album"
            title="Buat album"
            onClick={openCreateModal}
          >
            +
          </button>
        </div>

        {albums.length === 0 ? (
          <div className="sidebar-empty">
            <span className="sidebar-empty-icon" aria-hidden="true">
              ▱
            </span>
            <p>Belum ada album</p>
            <button
              className="text-button"
              type="button"
              onClick={openCreateModal}
            >
              Buat album pertama
            </button>
          </div>
        ) : (
          <nav className="album-tree" aria-label="Album foto">
            {albumHierarchyNodes(albumHierarchyTree)}
            <button
              className="tree-add-button"
              type="button"
              onClick={openCreateModal}
            >
              <span aria-hidden="true">+</span>
              Tambah album
            </button>
          </nav>
        )}

        <div className="sidebar-footer">
          <div className="footer-emblem" aria-hidden="true">
            ✳
          </div>
          <span>
            Kenangan baik,
            <br />
            tertata rapi.
          </span>
        </div>
      </aside>

      <main className="workspace">
        <div className="sticky-header">
          <header className="topbar">
            <label className="search-box">
              <span aria-hidden="true">⌕</span>
              <input
                type="search"
                aria-label="Cari foto atau album"
                placeholder="Cari berdasarkan nama album..."
              />
              <kbd>⌘ K</kbd>
            </label>
            <div className="topbar-actions">
              <span className="save-status">
                <span aria-hidden="true">✓</span> Semua perubahan tersimpan
              </span>
              <button
                className="primary-button upload-button"
                type="button"
                onClick={uploadToSelectedAlbum}
                disabled={
                  !selectedAlbum || importProgress?.status === 'running'
                }
                title={
                  selectedAlbum
                    ? 'Upload ke album terpilih'
                    : 'Buat dan pilih album untuk mengaktifkan upload'
                }
              >
                <span aria-hidden="true">＋</span>
                Upload
              </button>
              <button
                className="icon-button help-button"
                type="button"
                aria-label="Bantuan"
              >
                ?
              </button>
              <div className="profile-menu-anchor" ref={profileMenuAnchorRef}>
                <button
                  className="avatar-button"
                  type="button"
                  aria-label="Profil"
                  aria-expanded={isProfileMenuOpen}
                  onClick={() => {
                    if (isProfileMenuOpen) {
                      fadeOutPopup(profileMenuRef.current, () =>
                        setIsProfileMenuOpen(false),
                      );
                    } else {
                      openProfileMenu();
                    }
                  }}
                >
                  K
                </button>
              </div>
            </div>
          </header>
          <div
            className={`toolbar-stage${selectedPhotoIds.size > 0 ? ' has-selection' : ''}`}
          >
            <div className="toolbar">
              <div className="filter-tabs" aria-label="Filter foto">
                <button className="is-active" type="button">
                  Semua foto
                </button>
                <button type="button">Foto</button>
                <button type="button">Video</button>
                <button type="button">♡ Favorit</button>
              </div>
              <div className="city-filters" aria-label="Filter kota">
                {['Semua kota', 'Mekkah', 'Madinah', 'Jeddah', 'Taif'].map(
                  (city) => (
                    <button
                      className={`city-filter${selectedCity === city ? ' is-active' : ''}`}
                      type="button"
                      key={city}
                      onClick={() => setSelectedCity(city)}
                    >
                      {city}
                    </button>
                  ),
                )}
              </div>
            </div>
            <div
              className="selection-toolbar"
              aria-live="polite"
              aria-label="Foto terpilih"
            >
              <button
                className="icon-button selection-close"
                type="button"
                aria-label="Batalkan pilihan"
                title="Batalkan pilihan"
                onClick={clearPhotoSelection}
              >
                ×
              </button>
              <strong>Foto dipilih: {selectedPhotoIds.size}</strong>
              <button
                className="selection-delete-button"
                type="button"
                onClick={() => void deleteSelectedPhotos()}
                aria-label="Hapus foto terpilih"
                title="Hapus foto terpilih (Delete / Backspace)"
                aria-keyshortcuts="Delete Backspace"
              >
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  width="24"
                  height="24"
                  fill="none"
                >
                  <path
                    d="M4 7h16M9 4h6m-9.5 3 .8 12a1.5 1.5 0 0 0 1.5 1.4h8.4a1.5 1.5 0 0 0 1.5-1.4l.8-12M10 10v7m4-7v7"
                    stroke="currentColor"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth="1.8"
                  />
                </svg>
              </button>
            </div>
          </div>
        </div>

        <div className="content-area">
          {importProgress?.status === 'running' && (
            <section
              className="import-progress"
              role="status"
              aria-live="polite"
            >
              <div className="import-progress-heading">
                <span className="import-spinner" aria-hidden="true" />
                <strong>Mengunggah foto</strong>
              </div>
              <p className="import-progress-summary">
                {importProgress.completed} / {importProgress.total} foto ·{' '}
                {importProgress.workerCount} worker
              </p>
              <progress
                value={importProgress.completed}
                max={importProgress.total}
              />
            </section>
          )}

          {photos.length > 0 ? (
            <section
              className={`photo-grid${selectedPhotoIds.size > 0 ? ' has-selection' : ''}`}
              aria-label="Foto album"
            >
              {photos.map((photo) => {
                const isSelected = selectedPhotoIds.has(photo.id);
                const isRangePreview = shiftPreviewPhotoIds.has(photo.id);
                return (
                  <div
                    className={`photo-tile${isSelected ? ' is-selected' : ''}${isRangePreview ? ' is-range-preview' : ''}`}
                    key={photo.id}
                    onMouseEnter={() => setHoveredPhotoId(photo.id)}
                    onMouseLeave={() => setHoveredPhotoId(null)}
                    onClick={(event) => handlePhotoClick(event, photo.id)}
                    onContextMenu={(event) =>
                      openContextMenu(event, 'photo', photo)
                    }
                  >
                    <img
                      className="photo-grid-image"
                      src={photo.thumbnail}
                      alt=""
                      draggable={false}
                      onClick={(event) => {
                        event.stopPropagation();
                        handlePhotoClick(event, photo.id);
                      }}
                    />
                    <button
                      className="photo-selection-indicator"
                      type="button"
                      aria-label={`${isSelected ? 'Batalkan pilihan' : 'Pilih'} ${photo.filename}`}
                      aria-pressed={isSelected}
                      onClick={(event) => {
                        event.stopPropagation();
                        if (
                          event.shiftKey ||
                          event.metaKey ||
                          event.ctrlKey ||
                          selectedPhotoIds.size > 0
                        ) {
                          handlePhotoClick(event, photo.id);
                        } else {
                          selectPhoto(photo.id);
                        }
                      }}
                    >
                      ✓
                    </button>
                  </div>
                );
              })}
            </section>
          ) : (
            <section className="gallery-empty">
              <div className="empty-art" aria-hidden="true">
                <div className="empty-sun" />
                <div className="empty-mountain empty-mountain-back" />
                <div className="empty-mountain empty-mountain-front" />
                <div className="empty-photo">
                  <span>✦</span>
                </div>
              </div>
              {selectedAlbum ? (
                <>
                  <h2>{selectedAlbum.group_name} masih kosong</h2>
                  <p>
                    {selectedAlbum.hierarchy
                      .map((level) => `${level.label}: ${level.value}`)
                      .join(' · ')}
                  </p>
                  <p className="empty-hint">
                    Foto yang diunggah akan masuk ke album ini.
                  </p>
                </>
              ) : (
                <>
                  <h2>
                    {albums.length === 0
                      ? 'Mulai dengan membuat album'
                      : 'Pilih album'}
                  </h2>
                  <p>
                    {albums.length === 0
                      ? 'Tentukan sendiri nama dan susunan level album untuk menata foto perjalanan.'
                      : 'Pilih album dari panel navigasi untuk melihat dan mengelola fotonya.'}
                  </p>
                  {albums.length === 0 && (
                    <button
                      className="primary-button create-first-button"
                      type="button"
                      onClick={openCreateModal}
                    >
                      <span aria-hidden="true">＋</span>
                      Buat album
                    </button>
                  )}
                </>
              )}
            </section>
          )}
        </div>
      </main>

      {contextMenu && (
        <div
          className="context-menu"
          data-context-menu
          data-animated-popup
          ref={contextMenuRef}
          role="menu"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onContextMenu={(event) => event.preventDefault()}
        >
          {contextMenu.kind === 'album' ? (
            <>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  dismissContextMenu(() => {
                    setRenamingAlbum(contextMenu.album);
                    setRenameValue(contextMenu.album.group_name);
                    setRenameError('');
                  });
                }}
              >
                Ganti nama album
              </button>
              <button
                className="context-menu-danger"
                type="button"
                role="menuitem"
                disabled={contextMenu.album.photo_count > 0}
                title={
                  contextMenu.album.photo_count > 0
                    ? 'Kosongkan album terlebih dahulu'
                    : undefined
                }
                onClick={() => {
                  dismissContextMenu(() => void deleteAlbum(contextMenu.album));
                }}
              >
                Hapus album
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  dismissContextMenu(() => {
                    if (selectedPhotoIds.has(contextMenu.photo.id)) {
                      togglePhotoSelection(contextMenu.photo.id);
                    } else {
                      selectPhoto(contextMenu.photo.id);
                    }
                  });
                }}
              >
                {selectedPhotoIds.has(contextMenu.photo.id)
                  ? 'Batalkan pilihan'
                  : 'Pilih'}
              </button>
              <button
                className="context-menu-danger"
                type="button"
                role="menuitem"
                onClick={() => {
                  dismissContextMenu(() => void deletePhoto(contextMenu.photo));
                }}
              >
                Hapus foto
              </button>
            </>
          )}
        </div>
      )}

      {isProfileMenuOpen &&
        profileMenuPosition &&
        createPortal(
          <div
            className="profile-menu"
            data-animated-popup
            ref={profileMenuRef}
            role="menu"
            aria-label="Profil"
            style={{
              top: profileMenuPosition.top,
              left: profileMenuPosition.left,
            }}
          >
            <span className="profile-menu-heading">Profil</span>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                fadeOutPopup(profileMenuRef.current, () => {
                  setSettingsDraft(albumSettings);
                  setSettingsError('');
                  setIsProfileMenuOpen(false);
                  setIsSettingsModalOpen(true);
                });
              }}
            >
              Pengaturan
            </button>
          </div>,
          document.body,
        )}

      {renamingAlbum && (
        <div
          className="modal-backdrop"
          data-animated-popup
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              fadeOutPopup(event.currentTarget, () => {
                setRenamingAlbum(null);
                setRenameError('');
              });
            }
          }}
        >
          <section
            className="album-modal rename-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="rename-album-title"
          >
            <div className="modal-heading">
              <div>
                <p className="eyebrow">ALBUM</p>
                <h2 id="rename-album-title">Ganti nama album</h2>
              </div>
              <button
                className="icon-button modal-close"
                type="button"
                aria-label="Tutup"
                onClick={(event) => {
                  fadeOutPopup(
                    event.currentTarget.closest('[data-animated-popup]'),
                    () => {
                      setRenamingAlbum(null);
                      setRenameError('');
                    },
                  );
                }}
              >
                ×
              </button>
            </div>
            <form onSubmit={renameAlbum}>
              <label>
                Nama album
                <input
                  autoFocus
                  required
                  maxLength={80}
                  value={renameValue}
                  onChange={(event) => setRenameValue(event.target.value)}
                />
              </label>
              {renameError && <p className="form-error">{renameError}</p>}
              <div className="modal-actions">
                <button
                  className="secondary-button"
                  type="button"
                  onClick={(event) => {
                    fadeOutPopup(
                      event.currentTarget.closest('[data-animated-popup]'),
                      () => {
                        setRenamingAlbum(null);
                        setRenameError('');
                      },
                    );
                  }}
                >
                  Batal
                </button>
                <button className="primary-button" type="submit">
                  Simpan
                </button>
              </div>
            </form>
          </section>
        </div>
      )}

      {isSettingsModalOpen && (
        <div
          className="modal-backdrop"
          data-animated-popup
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              fadeOutPopup(event.currentTarget, () =>
                setIsSettingsModalOpen(false),
              );
            }
          }}
        >
          <section
            className="album-modal settings-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="album-settings-title"
          >
            <div className="modal-heading">
              <div>
                <p className="eyebrow">PROFIL</p>
                <h2 id="album-settings-title">Pengaturan album</h2>
              </div>
              <button
                className="icon-button modal-close"
                type="button"
                aria-label="Tutup"
                onClick={(event) =>
                  fadeOutPopup(
                    event.currentTarget.closest('[data-animated-popup]'),
                    () => setIsSettingsModalOpen(false),
                  )
                }
              >
                ×
              </button>
            </div>
            <p className="modal-description">
              Atur susunan level yang akan digunakan saat membuat album baru.
              Album yang sudah ada tidak berubah.
            </p>

            <form onSubmit={saveAlbumSettings}>
              <div className="settings-section-heading">Level album</div>
              <div className="hierarchy-editor">
                {settingsDraft.hierarchyLabels.map((label, index) => (
                  <div className="settings-level-row" key={index}>
                    <span className="hierarchy-editor-index">{index + 1}</span>
                    <label>
                      {index === 0 ? 'Level tetap' : 'Nama level'}
                      <input
                        required={index !== 0}
                        maxLength={40}
                        value={label}
                        readOnly={index === 0}
                        onChange={(event) => {
                          const value = event.target.value;
                          setSettingsDraft((current) => ({
                            ...current,
                            hierarchyLabels: current.hierarchyLabels.map(
                              (currentLabel, levelIndex) =>
                                levelIndex === index ? value : currentLabel,
                            ),
                          }));
                        }}
                      />
                    </label>
                    {index === 0 ? (
                      <span
                        className="settings-level-locked"
                        aria-hidden="true"
                      >
                        Terkunci
                      </span>
                    ) : (
                      <button
                        className="icon-button hierarchy-remove-button"
                        type="button"
                        aria-label={`Hapus level ${index + 1}`}
                        title={
                          settingsDraft.hierarchyLabels.length <= 2
                            ? 'Level album minimal dua'
                            : 'Hapus level'
                        }
                        disabled={settingsDraft.hierarchyLabels.length <= 2}
                        onClick={() =>
                          setSettingsDraft((current) => ({
                            ...current,
                            hierarchyLabels: current.hierarchyLabels.filter(
                              (_, levelIndex) => levelIndex !== index,
                            ),
                          }))
                        }
                      >
                        ×
                      </button>
                    )}
                  </div>
                ))}
                <button
                  className="text-button hierarchy-add-button"
                  type="button"
                  disabled={settingsDraft.hierarchyLabels.length >= 10}
                  onClick={() =>
                    setSettingsDraft((current) => ({
                      ...current,
                      hierarchyLabels: [...current.hierarchyLabels, ''],
                    }))
                  }
                >
                  + Tambah level
                </button>
              </div>

              <label className="settings-toggle">
                <input
                  type="checkbox"
                  checked={settingsDraft.nameByDepartureDate}
                  onChange={(event) =>
                    setSettingsDraft((current) => ({
                      ...current,
                      nameByDepartureDate: event.target.checked,
                    }))
                  }
                />
                <span>
                  <strong>Namakan album sesuai tanggal keberangkatan</strong>
                  <small>
                    Level terakhir otomatis memakai format seperti “5 November”.
                  </small>
                </span>
              </label>

              {settingsError && <p className="form-error">{settingsError}</p>}
              <div className="modal-actions">
                <button
                  className="secondary-button"
                  type="button"
                  onClick={(event) =>
                    fadeOutPopup(
                      event.currentTarget.closest('[data-animated-popup]'),
                      () => setIsSettingsModalOpen(false),
                    )
                  }
                >
                  Batal
                </button>
                <button className="primary-button" type="submit">
                  Simpan pengaturan
                </button>
              </div>
            </form>
          </section>
        </div>
      )}

      {isCreateModalOpen && (
        <div
          className="modal-backdrop"
          data-animated-popup
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              fadeOutPopup(event.currentTarget, () =>
                setIsCreateModalOpen(false),
              );
            }
          }}
        >
          <section
            className="album-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="create-album-title"
          >
            <div className="modal-heading">
              <div>
                <p className="eyebrow">STRUKTUR BARU</p>
                <h2 id="create-album-title">Buat album</h2>
              </div>
              <button
                className="icon-button modal-close"
                type="button"
                aria-label="Tutup"
                onClick={(event) =>
                  fadeOutPopup(
                    event.currentTarget.closest('[data-animated-popup]'),
                    () => setIsCreateModalOpen(false),
                  )
                }
              >
                ×
              </button>
            </div>
            <p className="modal-description">
              Isi nilai untuk setiap level dan tentukan tanggal keberangkatan
              album.
            </p>

            <form onSubmit={createAlbum}>
              <div className="album-date-fields">
                <label>
                  Tanggal keberangkatan
                  <input
                    type="date"
                    required
                    value={formDepartureDate}
                    onChange={(event) =>
                      setFormDepartureDate(event.target.value)
                    }
                  />
                </label>
                <label>
                  Tanggal kepulangan
                  <input
                    type="date"
                    required
                    min={formDepartureDate || undefined}
                    value={formReturnDate}
                    onChange={(event) => setFormReturnDate(event.target.value)}
                  />
                </label>
              </div>
              <div className="hierarchy-editor">
                {formValues.hierarchy.map((level, index) => (
                  <div className="hierarchy-editor-row" key={index}>
                    <span className="hierarchy-editor-index">{index + 1}</span>
                    <label>
                      {index === 0 ? 'Tahun (otomatis)' : level.label}
                      <input
                        required={
                          index !== 0 &&
                          !(
                            albumSettings.nameByDepartureDate &&
                            index === formValues.hierarchy.length - 1
                          )
                        }
                        readOnly={
                          index === 0 ||
                          (albumSettings.nameByDepartureDate &&
                            index === formValues.hierarchy.length - 1)
                        }
                        maxLength={100}
                        placeholder={
                          index === 0
                            ? 'Terisi dari tanggal keberangkatan'
                            : albumSettings.nameByDepartureDate &&
                                index === formValues.hierarchy.length - 1
                              ? 'Diisi dari tanggal keberangkatan'
                              : `Isi ${level.label.toLocaleLowerCase()}`
                        }
                        value={
                          index === 0
                            ? formDepartureDate.slice(0, 4)
                            : albumSettings.nameByDepartureDate &&
                                index === formValues.hierarchy.length - 1
                              ? formatDepartureDate(formDepartureDate)
                              : level.value
                        }
                        onChange={(event) =>
                          updateHierarchyLevel(
                            index,
                            'value',
                            event.target.value,
                          )
                        }
                      />
                    </label>
                  </div>
                ))}
              </div>
              <label className="member-count-field">
                <span>
                  Jumlah anggota
                  <span
                    className="field-help"
                    role="img"
                    tabIndex={0}
                    aria-label="Jumlah anggota akan digunakan untuk fitur pengenalan wajah menentukan anggota perjalanan."
                    title="Jumlah anggota akan digunakan oleh fitur pengenalan wajah untuk menentukan siapa saja yang merupakan anggota dalam perjalanan."
                  >
                    ?
                  </span>
                </span>
                <input
                  type="number"
                  min="1"
                  max="100000"
                  step="1"
                  required
                  value={formMemberCount}
                  onChange={(event) => setFormMemberCount(event.target.value)}
                />
              </label>
              {formError && <p className="form-error">{formError}</p>}
              <div className="modal-actions">
                <button
                  className="secondary-button"
                  type="button"
                  onClick={(event) =>
                    fadeOutPopup(
                      event.currentTarget.closest('[data-animated-popup]'),
                      () => setIsCreateModalOpen(false),
                    )
                  }
                >
                  Batal
                </button>
                <button className="primary-button" type="submit">
                  Buat album
                </button>
              </div>
            </form>
          </section>
        </div>
      )}

      {isDeleteAllConfirmOpen && (
        <div
          className={`modal-backdrop delete-all-confirm-backdrop${isDeleteAllConfirmClosing ? ' is-closing' : ''}`}
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              closeDeleteAllConfirm();
            }
          }}
        >
          <section
            className={`album-modal delete-all-modal${isDeleteAllConfirmClosing ? ' is-closing' : ''}`}
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="delete-all-title"
            aria-describedby="delete-all-description"
          >
            <div className="modal-heading">
              <div>
                <p className="eyebrow">HAPUS SELURUH ALBUM</p>
                <h2 id="delete-all-title">Yakin ingin menghapus semua foto?</h2>
              </div>
            </div>
            <p id="delete-all-description" className="modal-description">
              {photos.length} foto akan dihapus dari Kilas. File foto asli di
              lokasi asal tidak akan dihapus. Tahan tombol sampai garis
              konfirmasi penuh untuk melanjutkan.
            </p>
            <div className="modal-actions">
              <button
                className="secondary-button"
                type="button"
                onClick={closeDeleteAllConfirm}
              >
                Batal
              </button>
              <button
                className={`hold-delete-button${isHoldingDelete ? ' is-holding' : ''}`}
                type="button"
                ref={holdDeleteButton}
                aria-label="Tahan untuk menghapus semua foto"
                onPointerDown={(event) => {
                  event.preventDefault();
                  startDeleteHold();
                }}
                onPointerUp={cancelDeleteHold}
                onPointerCancel={cancelDeleteHold}
                onPointerLeave={cancelDeleteHold}
                onKeyDown={(event) => {
                  if (
                    (event.key === ' ' || event.key === 'Enter') &&
                    !event.repeat
                  ) {
                    event.preventDefault();
                    startDeleteHold();
                  }
                }}
                onKeyUp={(event) => {
                  if (event.key === ' ' || event.key === 'Enter') {
                    cancelDeleteHold();
                  }
                }}
                onBlur={cancelDeleteHold}
                onClick={(event) => event.preventDefault()}
              >
                <svg
                  ref={holdDeleteSvg}
                  className="hold-delete-progress"
                  aria-hidden="true"
                  viewBox="0 0 100 40"
                  preserveAspectRatio="none"
                >
                  <path
                    ref={holdDeletePath}
                    pathLength="1"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeDasharray="1"
                    strokeDashoffset="1"
                    strokeLinejoin="round"
                  />
                </svg>
                <span>Tahan untuk menghapus</span>
              </button>
            </div>
          </section>
        </div>
      )}

      {photoPreview &&
        createPortal(
          <div
            className={`photo-preview-overlay${isPhotoPreviewClosing ? ' is-closing' : ''}${isPhotoPreviewInfoOpen ? '' : ' is-info-closed'}`}
            role="dialog"
            aria-modal="true"
            aria-label={`Pratinjau ${photoPreview.photo.filename}`}
            onAnimationEnd={(event) => {
              if (
                event.target === event.currentTarget &&
                event.animationName === 'photo-preview-fade-out'
              ) {
                finishClosingPhotoPreview();
              }
            }}
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) {
                closePhotoPreview();
              }
            }}
          >
            <div
              className="photo-preview-stage"
              ref={photoPreviewStageRef}
              onMouseDown={(event) => {
                if (event.target === event.currentTarget) {
                  closePhotoPreview();
                }
              }}
            >
              <button
                className="photo-preview-close"
                type="button"
                aria-label="Kembali ke galeri"
                onClick={closePhotoPreview}
                ref={photoPreviewCloseButton}
              >
                ←
              </button>
              <div className="photo-preview-actions">
                <button
                  className="photo-preview-action photo-preview-action--danger"
                  type="button"
                  aria-label="Hapus foto"
                  title="Hapus foto"
                  onClick={() => void deletePhoto(photoPreview.photo)}
                >
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M3 6h18" />
                    <path d="M8 6V4h8v2" />
                    <path d="M19 6l-1 14H6L5 6" />
                    <path d="M10 11v6" />
                    <path d="M14 11v6" />
                  </svg>
                </button>
                <button
                  className={`photo-preview-action${isPhotoPreviewInfoOpen ? ' is-active' : ''}`}
                  type="button"
                  aria-label={
                    isPhotoPreviewInfoOpen
                      ? 'Tutup info foto'
                      : 'Buka info foto'
                  }
                  aria-expanded={isPhotoPreviewInfoOpen}
                  title={isPhotoPreviewInfoOpen ? 'Tutup info' : 'Buka info'}
                  onClick={togglePhotoPreviewInfo}
                >
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <circle cx="12" cy="12" r="10" />
                    <path d="M12 16v-4" />
                    <path d="M12 8h.01" />
                  </svg>
                </button>
              </div>
              <button
                className="photo-preview-nav photo-preview-nav--previous"
                type="button"
                aria-label="Foto sebelumnya"
                disabled={
                  photos.findIndex(
                    (photo) => photo.id === photoPreview.photo.id,
                  ) <= 0
                }
                onClick={() => navigatePhotoPreview(-1)}
              >
                ‹
              </button>
              <div
                className="photo-preview-image-wrap"
                ref={photoPreviewWrapRef}
                key={photoPreview.photo.id}
                onMouseDown={(event) => {
                  if (
                    event.button === 0 &&
                    event.target === event.currentTarget &&
                    activeTouchPointersRef.current.size === 0
                  ) {
                    closePhotoPreview();
                  }
                }}
                onPointerDown={handlePreviewWrapPointerDown}
                onPointerMove={handlePreviewWrapPointerMove}
                onPointerUp={handlePreviewWrapPointerEnd}
                onPointerCancel={handlePreviewWrapPointerEnd}
              >
                {photoPreview.imageSrc && (
                  <img
                    ref={photoPreviewImageRef}
                    className={`photo-preview-image${
                      photoZoom.scale > minPhotoZoom ? ' is-zoomed' : ''
                    }${isPanningPhoto ? ' is-panning' : ''}${
                      photoZoom.isAnimating ? ' is-zoom-animating' : ''
                    }`}
                    key={`${photoPreview.photo.id}-${
                      photoPreview.imageSrc === photoPreview.photo.thumbnail
                        ? 'thumbnail'
                        : 'original'
                    }`}
                    src={photoPreview.imageSrc}
                    alt={photoPreview.photo.filename}
                    draggable={false}
                    style={{
                      transform: `translate3d(${photoZoom.x}px, ${photoZoom.y}px, 0) scale(${photoZoom.scale})`,
                    }}
                    onDoubleClick={handlePreviewImageDoubleClick}
                    onPointerDown={handlePreviewImagePointerDown}
                    onLoad={(event) => {
                      setPreviewDimensions({
                        photoId: photoPreview.photo.id,
                        width: event.currentTarget.naturalWidth,
                        height: event.currentTarget.naturalHeight,
                      });
                    }}
                  />
                )}
              </div>
              <button
                className="photo-preview-nav photo-preview-nav--next"
                type="button"
                aria-label="Foto berikutnya"
                disabled={
                  photos.findIndex(
                    (photo) => photo.id === photoPreview.photo.id,
                  ) >=
                  photos.length - 1
                }
                onClick={() => navigatePhotoPreview(1)}
              >
                ›
              </button>
              <p className="photo-preview-counter">
                {photos.findIndex(
                  (photo) => photo.id === photoPreview.photo.id,
                ) + 1}{' '}
                / {photos.length}
              </p>
            </div>

            <aside
              className="photo-preview-info"
              aria-hidden={!isPhotoPreviewInfoOpen}
            >
              <div className="photo-preview-info-heading">
                <h2>Info</h2>
              </div>
              <section className="photo-preview-info-section">
                <h3>Detail</h3>
                <dl>
                  <div>
                    <dt>Nama file</dt>
                    <dd title={photoPreview.photo.filename}>
                      {photoPreview.photo.filename}
                    </dd>
                  </div>
                  <div>
                    <dt>Diimpor</dt>
                    <dd>{formatPhotoDate(photoPreview.photo.created_at)}</dd>
                  </div>
                  <div>
                    <dt>Ukuran file</dt>
                    <dd>{formatFileSize(photoPreview.photo.file_size)}</dd>
                  </div>
                  {photoPreview.imageSrc &&
                    photoPreview.imageSrc !== photoPreview.photo.thumbnail &&
                    previewDimensions?.photoId === photoPreview.photo.id && (
                      <div>
                        <dt>Dimensi</dt>
                        <dd>
                          {previewDimensions.width} × {previewDimensions.height}
                        </dd>
                      </div>
                    )}
                  <div>
                    <dt>Format</dt>
                    <dd>
                      {photoPreview.photo.mime_type ?? 'Format tidak diketahui'}
                    </dd>
                  </div>
                  {selectedAlbum && (
                    <div>
                      <dt>Album</dt>
                      <dd>
                        {selectedAlbum.hierarchy
                          .map((level) => level.value)
                          .join(' / ')}
                      </dd>
                    </div>
                  )}
                </dl>
              </section>
              <p className="photo-preview-hint">
                Gunakan tombol panah untuk berpindah foto
              </p>
            </aside>
          </div>,
          document.body,
        )}
    </div>
  );
}

const root = createRoot(document.getElementById('root')!);

root.render(<App />);
