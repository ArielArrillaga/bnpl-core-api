import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Roles } from '../../../common/auth/decorators.js';
import { Role } from '../../../common/auth/role.js';
import { ReconciliationService } from '../application/reconciliation.service.js';
import {
  ReconciliationItemResponse,
  ReconciliationRunResponse,
  RunReconciliationRequest,
} from './reconciliation.dto.js';

@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('admin')
export class ReconciliationController {
  constructor(private readonly reconciliation: ReconciliationService) {}

  /**
   * Reconcile a business day now (yesterday's runs on its own). Safe to
   * repeat: what an earlier run fixed matches the next time.
   */
  @Post('jobs/reconciliation/run')
  @HttpCode(200)
  async run(
    @Body() body: RunReconciliationRequest,
  ): Promise<ReconciliationRunResponse> {
    return ReconciliationRunResponse.from(
      await this.reconciliation.run(body.businessDate),
    );
  }

  /** The latest runs, newest first. */
  @Get('reconciliation/runs')
  async runs(): Promise<ReconciliationRunResponse[]> {
    const runs = await this.reconciliation.listRuns();
    return runs.map((run) => ReconciliationRunResponse.from(run));
  }

  /** What a run found, and what it fixed. */
  @Get('reconciliation/runs/:id/items')
  async items(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ReconciliationItemResponse[]> {
    const items = await this.reconciliation.listItems(id);
    return items.map((item) => ReconciliationItemResponse.from(item));
  }
}
