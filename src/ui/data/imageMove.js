import { invoke, subscribe, CHANNELS } from './ipc';

export const IMAGE_MOVE_TYPE = 'application/x-pav-image-move';
export const isImageMoveDrag = event => Array.from(event.dataTransfer?.types || []).includes(IMAGE_MOVE_TYPE);
export const requestImageMove = request => invoke(CHANNELS.MOVE_IMAGES, request);
export const subscribeImageMoves = listener => subscribe(CHANNELS.IMAGES_MOVED, listener);
