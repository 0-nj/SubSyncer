/** Image builders supply the exact source revision; never include credentials here. */
export const buildRevision=/^[a-f0-9]{7,64}(?:-dirty)?$/.test(process.env.SOURCE_REVISION??'')?process.env.SOURCE_REVISION!:'development';
