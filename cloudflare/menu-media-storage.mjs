import {fail} from './core.mjs';
import {readObject} from './r2-media.mjs';

export function createMenuStorage(env) {
  return {
    async save(cafe,image,photo) {return {bytes:photo.buffer};},
    async read(image) {
      if(image.bytes) return image.bytes;
      if(image.object_key) return (await readObject(env,image.object_key)).body;
      fail(404,'not_found','Image not found');
    }
  };
}
