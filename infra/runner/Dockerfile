# What a job finds: the GitHub runner, a Docker client, FFmpeg, build tools and the browser's libraries.
# There is no root and no sudo inside, so a system package that a job needs is added here.
FROM ubuntu:24.04
RUN apt-get update -q \
  && DEBIAN_FRONTEND=noninteractive apt-get install -yq --no-install-recommends \
    build-essential ca-certificates curl ffmpeg git jq python3 unzip xz-utils zstd \
  && rm -rf /var/lib/apt/lists/*
COPY --from=docker:29-cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker:29-cli /usr/local/libexec/docker/cli-plugins /usr/local/libexec/docker/cli-plugins
COPY --from=node:24-slim /usr/local/bin/node /usr/local/bin/node
COPY --from=node:24-slim /usr/local/lib/node_modules /usr/local/lib/node_modules
# The version of @playwright/test in e2e/package.json. A newer one may need new libraries.
RUN node /usr/local/lib/node_modules/npm/bin/npx-cli.js --yes playwright@1.63.0 install-deps chromium \
  && rm -rf /var/lib/apt/lists/* /root/.npm

# The runner updates itself after this first version.
ARG VERSION=2.339.1
# Not 1000, which is a person on the PC. The jobs' Docker runs as the same user, so both read the checkout.
RUN useradd --uid 20002 --create-home --shell /bin/bash runner \
  && case "$(uname -m)" in \
    x86_64) arch=x64 sha=54f810059f43463d2caf9d57fec2fc04fab8f57fd207c6d77be57ff7f07ba11f ;; \
    aarch64) arch=arm64 sha=e281e58381a03c67a5f4387b0323ac57c879e24872a46e14570b1ef0690f49d0 ;; \
  esac \
  && curl -fsSL -o /tmp/runner.tar.gz \
    "https://github.com/actions/runner/releases/download/v$VERSION/actions-runner-linux-$arch-$VERSION.tar.gz" \
  && echo "$sha  /tmp/runner.tar.gz" | sha256sum -c - \
  && mkdir /home/runner/actions-runner && tar -xzf /tmp/runner.tar.gz -C /home/runner/actions-runner \
  && rm /tmp/runner.tar.gz && /home/runner/actions-runner/bin/installdependencies.sh \
  && chown -R runner:runner /home/runner
COPY --chmod=755 clean-docker.sh deploy-guard.sh /usr/local/bin/
ENV LANG=C.UTF-8 ACTIONS_RUNNER_HOOK_JOB_STARTED=/usr/local/bin/clean-docker.sh
USER runner
WORKDIR /home/runner/actions-runner
CMD ["./run.sh"]
