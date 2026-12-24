# Keep memory extraction notices internal

Background memory extraction already persists its results. Replaying its change notice as a `user` message made internal maintenance text look like a new user request and could cause the model to repeat that text in its visible answer. The runtime now leaves the notice out of the next turn context; memory remains available through the memory tools and existing memory context.
