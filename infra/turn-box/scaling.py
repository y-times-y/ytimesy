"""Lets the turn runner box group grow and shrink by itself (run with boto3).

  python3 infra/turn-box/scaling.py            # show what would be set
  python3 infra/turn-box/scaling.py --apply
  python3 infra/turn-box/scaling.py --remove   # back to a fixed size

Every box logs its load once a minute (box-runner.ts, "turn_box.load"); a
metric filter turns it into BusyPercent, averaged over the boxes.

- Out: 60% busy for a minute adds a box, 85% adds two, up to --max.
- In: 20% or less for 30 minutes removes one, down to --min. With one box
  fewer the rest are at 40% at most, well under the line that adds one.
- A box being removed takes no new turns and has an hour to finish its own:
  the lifecycle hook holds it, and it reads that it is leaving from its own
  metadata (box-leaving.ts). Apply only once the boxes run that program.

While a new box starts, turns run in their chat's Durable Object.
"""
import argparse

import boto3
from botocore.exceptions import ClientError

parser = argparse.ArgumentParser()
parser.add_argument("--region", default="us-east-1")
parser.add_argument("--name", default="ytimesy-turn-box")
parser.add_argument("--log-group", default="/ytimesy/box")
parser.add_argument("--min", type=int, default=2)
parser.add_argument("--max", type=int, default=6)
parser.add_argument("--apply", action="store_true")
parser.add_argument("--remove", action="store_true")
args = parser.parse_args()

NAMESPACE, METRIC = "ytimesy/turn-box", "BusyPercent"
FILTER, HOOK = "turn-box-load", "finish-turns"
OUT, IN = f"{args.name}-busy", f"{args.name}-quiet"
GROUP = {"AutoScalingGroupName": args.name}

asg = boto3.client("autoscaling", region_name=args.region)
cloudwatch = boto3.client("cloudwatch", region_name=args.region)
logs = boto3.client("logs", region_name=args.region)


def alarm(name, **condition):
    return {
        "AlarmName": name, "Namespace": NAMESPACE, "MetricName": METRIC, "Statistic": "Average", "Period": 60,
        # No reading is no reason to act.
        "TreatMissingData": "missing", **condition,
    }


def policy(name, steps, **extra):
    return {
        **GROUP, "PolicyName": name, "PolicyType": "StepScaling", "AdjustmentType": "ChangeInCapacity",
        "MetricAggregationType": "Average", "StepAdjustments": steps, **extra,
    }


plan = {
    "metric filter": dict(
        logGroupName=args.log_group, filterName=FILTER, filterPattern='{ $.event = "turn_box.load" }',
        metricTransformations=[{"metricName": METRIC, "metricNamespace": NAMESPACE, "metricValue": "$.busyPercent"}]),
    "lifecycle hook": dict(
        **GROUP, LifecycleHookName=HOOK, LifecycleTransition="autoscaling:EC2_INSTANCE_TERMINATING",
        HeartbeatTimeout=3600, DefaultResult="CONTINUE"),
    "size": dict(**GROUP, MinSize=args.min, MaxSize=args.max),
    "out": policy(OUT, [
        {"MetricIntervalLowerBound": 0, "MetricIntervalUpperBound": 25, "ScalingAdjustment": 1},
        {"MetricIntervalLowerBound": 25, "ScalingAdjustment": 2}], EstimatedInstanceWarmup=240),
    "in": policy(IN, [{"MetricIntervalUpperBound": 0, "ScalingAdjustment": -1}]),
    "out alarm": alarm(OUT, Threshold=60, ComparisonOperator="GreaterThanOrEqualToThreshold", EvaluationPeriods=1),
    "in alarm": alarm(IN, Threshold=20, ComparisonOperator="LessThanOrEqualToThreshold", EvaluationPeriods=30),
}

if args.remove:
    cloudwatch.delete_alarms(AlarmNames=[OUT, IN])
    for name in (OUT, IN):
        try:
            asg.delete_policy(**GROUP, PolicyName=name)
        except ClientError as error:
            print(name, error.response["Error"]["Code"])
    print("The group keeps its size; the hook stays, so a box still finishes its turns.")
elif not args.apply:
    for name, value in plan.items():
        print(name, value)
else:
    # The hook first: nothing may shrink before a leaving box is held.
    asg.put_lifecycle_hook(**plan["lifecycle hook"])
    logs.put_metric_filter(**plan["metric filter"])
    asg.update_auto_scaling_group(**plan["size"])
    for side in ("out", "in"):
        arn = asg.put_scaling_policy(**plan[side])["PolicyARN"]
        cloudwatch.put_metric_alarm(**plan[f"{side} alarm"], AlarmActions=[arn])
    print(f"{args.name} scales between {args.min} and {args.max}.")
