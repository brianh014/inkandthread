// The fakes at test speed for every test and every process a test starts, as played they stream and draw slowly like real models.
process.env.FAKE_STREAM_MS = "0";
process.env.FAKE_IMAGE_MS = "0";
