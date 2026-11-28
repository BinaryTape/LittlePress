# Build context: the installDist and font directory staged by build-compose-preview-image.sh.
# The image contains a JVM runtime, never Gradle, an Android SDK or generation credentials.
FROM eclipse-temurin:21-jre-jammy

RUN apt-get update && apt-get install -y --no-install-recommends \
      curl fontconfig fonts-dejavu-core libfreetype6 libstdc++6 libgl1 \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --create-home --uid 10001 littlepress

WORKDIR /app
COPY --chown=littlepress:littlepress compose-preview/ /app/
COPY --chown=littlepress:littlepress fonts/ /app/fonts/
# The existing build JDK extracted this library; runtime needs no archive tools or writable home.
COPY --chown=littlepress:littlepress native/ /app/native/
ENV LITTLEPRESS_PREVIEW_CJK_FONT=/app/fonts/NotoSansCJKsc-CJK.otf
ENV JAVA_TOOL_OPTIONS=-Dskiko.library.path=/app/native
ENV LITTLEPRESS_COMPOSE_PREVIEW_BIND=0.0.0.0
USER littlepress

# Hosted Compose attaches this image to a private network with no published port.
HEALTHCHECK --interval=30s --timeout=3s --start-period=15s --retries=3 \
  CMD curl --fail --silent --max-time 2 http://127.0.0.1:8210/health > /dev/null || exit 1
ENTRYPOINT ["/app/bin/compose-preview"]
