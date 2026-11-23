---
name: ml-pytorch-training
description: "PyTorch model training loops: datasets/dataloaders, reproducibility, checkpoints, evaluation and metrics."
stack_tags: [pytorch, torch, ml, machine-learning, deep-learning, python, training]
required_tools: [read, edit, write, shell, run_tests]
---

# ml-pytorch-training

## When to use
The task trains, fine-tunes or evaluates a PyTorch model.

## Rules
1. Reproducibility: set seeds (`torch`, `numpy`, `random`), record config and git SHA with every run.
2. Separate `Dataset` (indexing, transforms) from the training loop; `DataLoader` with `num_workers` set from config.
3. Device handling in one place (`device = torch.device(...)`); move model and batches explicitly.
4. Loop: `model.train()` / `model.eval()` + `torch.no_grad()` for validation; `optimizer.zero_grad(set_to_none=True)`.
5. Checkpoint model + optimizer + scheduler + epoch; resume must reproduce the same next step.
6. Report metrics on a held-out split that is never used for tuning; log per-epoch train/val curves.
7. Start with a tiny overfit test (one batch reaches ~0 loss) before a full run.

## Testing
- Unit-test shapes and a 2-step training run on CPU with a tiny model.

## Common mistakes
- Data leakage between train and validation splits.
- Forgetting `model.eval()` (dropout/batchnorm still active).
