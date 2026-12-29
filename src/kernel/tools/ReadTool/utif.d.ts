declare module "utif" {
  interface TiffImageFileDirectory {
    readonly t256?: readonly number[];
    readonly t257?: readonly number[];
  }

  interface UtifModule {
    decode(buffer: Uint8Array): TiffImageFileDirectory[];
    decodeImage(buffer: Uint8Array, ifd: TiffImageFileDirectory): void;
    toRGBA8(ifd: TiffImageFileDirectory): Uint8Array;
  }

  const UTIF: UtifModule;
  export = UTIF;
}
