# The jobs' own Docker, run by a user who is nobody on the PC (see compose.yaml).
FROM docker:29-dind-rootless
USER root
RUN sed -i 's/^rootless:x:1000:1000:/rootless:x:20002:20002:/' /etc/passwd \
  && sed -i 's/^rootless:x:1000:/rootless:x:20002:/' /etc/group \
  && echo 'rootless:2100000:65536' | tee /etc/subuid > /etc/subgid \
  && mkdir -p /home/rootless/.local/share/docker && chown -R 20002:20002 /home/rootless
USER rootless
